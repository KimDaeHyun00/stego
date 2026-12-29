import {
  isAtomCommandInterrupted,
  isAtomCommandOutcomeUnknown,
  settlePromise,
  squashAtomCommandFailure,
} from "@stego-dev/client-runtime/state/runtime";
import type {
  BotId,
  BotTask,
  BotTaskAttachments,
  BotTaskId,
  EnvironmentId,
} from "@stego-dev/contracts";
import { useGT } from "gt-react";
import { useEffect } from "react";

import {
  awaitAttachmentUploads,
  getUploadedAttachments,
  readAttachmentUpload,
  refreshExpiredAttachmentUploads,
  releaseDraftAttachments,
  retryAttachmentUpload,
} from "~/lib/attachmentUploadQueue";
import { randomUUID } from "~/lib/utils";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import {
  addBotOutgoing,
  botComposerDraftKey,
  botComposerParentKey,
  botComposerReplyKey,
  claimedBotTaskIds,
  deliverInOrder,
  getBotDraft,
  patchBotDraft,
  patchBotOutgoing,
  releaseDeliveredBotOutgoing,
  removeBotOutgoing,
  setBotKind,
  type BotOutgoing,
} from "~/state/bots";
import { environmentSummaries } from "~/state/presentation";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { useAtomQueryRunner } from "~/state/use-atom-query-runner";

const SERVER_WAIT_MS = 60_000;
const LANDED_CHECKS = 4;
const LANDED_CHECK_GAP_MS = 750;

export type BotMessageToSend = Pick<
  BotOutgoing,
  "text" | "prompt" | "kind" | "attachments" | "replyToTaskId" | "intentCheck"
>;

/** Null when a file did not make it to the server, so nothing goes out without its attachments. */
export async function uploadedAttachments(
  environmentId: EnvironmentId,
  attachments: BotOutgoing["attachments"],
): Promise<BotTaskAttachments | null> {
  if (attachments.length === 0) return [];
  for (const image of attachments) {
    if (readAttachmentUpload(image.id)?.status === "failed") {
      retryAttachmentUpload({ environmentId, image });
    }
  }
  await refreshExpiredAttachmentUploads({ environmentId, images: attachments });
  await awaitAttachmentUploads(attachments.map((attachment) => attachment.id));
  const uploaded = getUploadedAttachments({ environmentId, images: attachments });
  if (uploaded === null) return null;
  return uploaded.filter(
    (attachment): attachment is BotTaskAttachments[number] =>
      attachment.type === "image" || attachment.type === "file",
  );
}

/** A message sent while the server is away goes out by itself once it is back. */
function serverIsBack(environmentId: EnvironmentId): Promise<boolean> {
  const { environmentsAtom } = environmentSummaries;
  const isAway = () => {
    const server = appAtomRegistry
      .get(environmentsAtom)
      .find((environment) => environment.environmentId === environmentId);
    return server !== undefined && server.connectionState !== "connected";
  };
  if (!isAway()) return Promise.resolve(true);
  return new Promise((resolve) => {
    const settle = (back: boolean) => {
      window.clearTimeout(timer);
      unsubscribe();
      resolve(back);
    };
    const unsubscribe = appAtomRegistry.subscribe(environmentsAtom, () => {
      if (!isAway()) settle(true);
    });
    const timer = window.setTimeout(() => settle(false), SERVER_WAIT_MS);
  });
}

/**
 * Sending without the wait: the message is on screen at once and the server catches up behind it.
 * What cannot be delivered stays in the conversation, with its reason and a way to try again.
 */
export function useBotDelivery({
  environmentId,
  botId,
  latestOrdinal,
}: {
  readonly environmentId: EnvironmentId;
  readonly botId: BotId;
  readonly latestOrdinal: number;
}) {
  const gt = useGT();
  const parentKey = botComposerParentKey(environmentId, botId);
  const enqueueTask = useAtomCommand(serverEnvironment.enqueueBotTask, {
    label: "bot task enqueue",
    reportFailure: false,
  });
  const readTasks = useAtomQueryRunner(serverEnvironment.botTasks, {
    label: "bot tasks after a lost answer",
    reportFailure: false,
    refresh: true,
  });

  const fail = (key: string, failure: string | null) =>
    patchBotOutgoing(parentKey, key, { status: "failed", failure });

  const settle = (message: BotOutgoing, taskId: BotTaskId) => {
    patchBotOutgoing(parentKey, message.key, { status: "sent", failure: null, taskId });
    releaseDraftAttachments(message.attachments);
  };

  /**
   * The row of a message whose answer was lost with the connection. Null when the server never
   * got it, undefined when the server could not be asked.
   */
  const landedRow = async (message: BotOutgoing): Promise<BotTaskId | null | undefined> => {
    for (let check = 0; check < LANDED_CHECKS; check += 1) {
      if (check > 0) await new Promise((resolve) => setTimeout(resolve, LANDED_CHECK_GAP_MS));
      if (!(await serverIsBack(environmentId))) return undefined;
      const read = await readTasks({ environmentId, input: { botId } });
      if (read._tag !== "Success") continue;
      const claimed = claimedBotTaskIds(parentKey);
      return (
        read.value.tasks.find(
          (task) =>
            task.ordinal > message.afterOrdinal &&
            task.kind === message.kind &&
            task.prompt === message.prompt &&
            !claimed.has(task.id),
        )?.id ?? null
      );
    }
    return undefined;
  };

  const deliver = async (message: BotOutgoing): Promise<void> => {
    if (!(await serverIsBack(environmentId))) {
      fail(message.key, gt`The server could not be reached.`);
      return;
    }
    if (message.unconfirmed) {
      const landed = await landedRow(message);
      if (landed === undefined) {
        fail(message.key, gt`The server could not be reached.`);
        return;
      }
      if (landed !== null) {
        settle(message, landed);
        return;
      }
    }
    const uploads = await settlePromise(() =>
      uploadedAttachments(environmentId, message.attachments),
    );
    if (uploads._tag !== "Success" || uploads.value === null) {
      fail(message.key, gt`A file could not be uploaded.`);
      return;
    }
    const result = await enqueueTask({
      environmentId,
      input: {
        botId,
        prompt: message.prompt,
        kind: message.kind,
        ...(message.replyToTaskId !== null ? { replyToTaskId: message.replyToTaskId } : {}),
        ...(uploads.value.length > 0 ? { attachments: uploads.value } : {}),
        ...(message.intentCheck ? { intentCheck: message.intentCheck } : {}),
      },
    });
    if (result._tag === "Success") {
      settle(message, result.value.task.id);
      return;
    }
    const interrupted = isAtomCommandInterrupted(result);
    if (interrupted || isAtomCommandOutcomeUnknown(result)) {
      patchBotOutgoing(parentKey, message.key, { unconfirmed: true });
      // Once more, and this time it looks first whether the message had arrived after all.
      if (!message.unconfirmed) return deliver({ ...message, unconfirmed: true });
    }
    const failure = interrupted ? null : squashAtomCommandFailure(result);
    fail(message.key, failure instanceof Error ? failure.message : null);
  };

  const start = (message: BotOutgoing) => {
    void deliverInOrder(parentKey, () => deliver(message));
  };

  const send = (message: BotMessageToSend) => {
    const outgoing: BotOutgoing = {
      ...message,
      key: `outgoing:${randomUUID()}`,
      createdAt: new Date().toISOString(),
      afterOrdinal: latestOrdinal,
      status: "sending",
      taskId: null,
      failure: null,
      unconfirmed: false,
    };
    addBotOutgoing(parentKey, outgoing);
    start(outgoing);
  };

  const retry = (message: BotOutgoing) => {
    const again: BotOutgoing = {
      ...message,
      createdAt: new Date().toISOString(),
      // One that may have arrived is still looked for from where it was first sent.
      afterOrdinal: message.unconfirmed ? message.afterOrdinal : latestOrdinal,
      status: "sending",
      failure: null,
    };
    patchBotOutgoing(parentKey, message.key, again);
    start(again);
  };

  /**
   * Puts an undelivered message back in the composer, ahead of anything typed since. An answer
   * goes back to its question while that is still open, else it becomes a message of its own.
   */
  const editUnsent = (message: BotOutgoing, questionOpen: boolean) => {
    const question = questionOpen ? message.replyToTaskId : null;
    const draftKey =
      question === null
        ? botComposerDraftKey(environmentId, botId, message.kind)
        : botComposerReplyKey(environmentId, botId, question);
    if (question === null) setBotKind(parentKey, message.kind);
    const draft = getBotDraft(draftKey);
    const text = [message.text, draft.text].filter((part) => part.trim() !== "").join("\n");
    patchBotDraft(draftKey, {
      text,
      cursor: message.text.length,
      attachments: [...message.attachments, ...draft.attachments],
    });
    removeBotOutgoing(parentKey, message.key);
  };

  const discard = (message: BotOutgoing) => {
    releaseDraftAttachments(message.attachments);
    for (const attachment of message.attachments) {
      if (attachment.type === "image") URL.revokeObjectURL(attachment.previewUrl);
    }
    removeBotOutgoing(parentKey, message.key);
  };

  /** Asks for finished work once more, word for word, and about the same question. */
  const askAgain = (task: BotTask) => {
    if (task.kind === "review") return;
    send({
      text: task.prompt,
      prompt: task.prompt,
      kind: task.kind,
      attachments: [],
      replyToTaskId: task.replyToTaskId ?? null,
    });
  };

  // oxlint-disable-next-line stego/no-unreasoned-state-sync -- drops delivered messages and their previews when the conversation leaves the screen
  useEffect(() => () => releaseDeliveredBotOutgoing(parentKey), [parentKey]);

  return { send, retry, editUnsent, discard, askAgain };
}
