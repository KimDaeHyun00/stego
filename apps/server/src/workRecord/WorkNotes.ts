// Has the text generation model put the work record into few words. It writes only about what
// somebody looks at, and what it could not write is shown in the conversation's own words.
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import type * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";

export interface WorkNotesJob<Entry extends { readonly id: string }, Written, E> {
  readonly entries: ReadonlyArray<Entry>;
  readonly promptFor: (entries: ReadonlyArray<Entry>) => {
    readonly prompt: string;
    readonly outputSchema: Schema.Decoder<Written>;
  };
  readonly keep: (entries: ReadonlyArray<Entry>, written: Written) => Effect.Effect<unknown, E>;
}

export class WorkNotes extends Context.Service<
  WorkNotes,
  {
    /** Returns at once. Leaves out what is being written already. */
    readonly write: <Entry extends { readonly id: string }, Written, E>(
      job: WorkNotesJob<Entry, Written, E>,
    ) => Effect.Effect<void>;
    readonly isWriting: Effect.Effect<boolean>;
    /** Ticks when some notes were kept or given up on. */
    readonly subscribe: Effect.Effect<Stream.Stream<void>, never, Scope.Scope>;
  }
>()("stego/workRecord/WorkNotes") {}

const BATCH_SIZE = 12;
const CONCURRENT_BATCHES = 3;
/** The list asks again each time something moves on, and a model that is down stays down a while. */
const PAUSE_AFTER_FAILURE = Duration.minutes(10);

const make = Effect.gen(function* () {
  const textGeneration = yield* TextGeneration.TextGeneration;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const fileSystem = yield* FileSystem.FileSystem;
  const scope = yield* Effect.scope;
  const turns = yield* Semaphore.make(CONCURRENT_BATCHES);
  const kept = yield* PubSub.sliding<void>(1);
  const underWay = new Set<string>();
  let pausedUntil = 0;

  const writeBatch = Effect.fn("WorkNotes.writeBatch")(
    function* <Entry extends { readonly id: string }, Written, E>(
      { keep, promptFor }: WorkNotesJob<Entry, Written, E>,
      batch: ReadonlyArray<Entry>,
    ) {
      if ((yield* Clock.currentTimeMillis) < pausedUntil) return;
      const { textGenerationModelSelection } = yield* serverSettings.getSettings;
      // Providers run in a working directory, and a note must not read a checkout.
      const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "stego-work-notes-" });
      const written = yield* textGeneration.generateWorkNotes({
        cwd,
        modelSelection: textGenerationModelSelection,
        ...promptFor(batch),
      });
      yield* keep(batch, written);
    },
    (writing, _job, batch) =>
      writing.pipe(
        Effect.scoped,
        Effect.catchCause((cause) =>
          Effect.gen(function* () {
            pausedUntil = (yield* Clock.currentTimeMillis) + Duration.toMillis(PAUSE_AFTER_FAILURE);
            yield* Effect.logWarning("could not write work notes", { cause });
          }),
        ),
        turns.withPermits(1),
        Effect.ensuring(
          Effect.suspend(() => {
            for (const { id } of batch) underWay.delete(id);
            return PubSub.publish(kept, undefined);
          }),
        ),
      ),
  );

  return WorkNotes.of({
    write: Effect.fn("WorkNotes.write")(function* (job) {
      if ((yield* Clock.currentTimeMillis) < pausedUntil) return;
      const entries = job.entries.filter(({ id }) => !underWay.has(id));
      for (const { id } of entries) underWay.add(id);
      yield* Effect.forEach(Arr.chunksOf(entries, BATCH_SIZE), (batch) => writeBatch(job, batch), {
        concurrency: "unbounded",
        discard: true,
      }).pipe(Effect.forkIn(scope));
    }),
    isWriting: Effect.sync(() => underWay.size > 0),
    subscribe: Effect.map(PubSub.subscribe(kept), Stream.fromSubscription),
  });
});

export const layer = Layer.effect(WorkNotes, make);
