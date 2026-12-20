import { EnvironmentId, type McpServerConfig } from "@stego-dev/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, render } from "../../../test/render";

const { save, signOut } = vi.hoisted(() => ({
  save: vi.fn(async () => ({ _tag: "Success" as const, value: undefined })),
  signOut: vi.fn(async () => ({ _tag: "Success" as const, value: undefined })),
}));

vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((command: unknown) =>
    command === "updateSettings"
      ? save
      : command === "mcpGatewaySignOut"
        ? signOut
        : vi.fn()) as never,
}));

vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      updateSettings: "updateSettings",
      mcpGatewaySignOut: "mcpGatewaySignOut",
    } as unknown as typeof actual.serverEnvironment,
  };
});

import { useMcpServerDialog, type McpServerDialogPreset } from "./McpServerDialog";

const environmentId = EnvironmentId.make("env-test");
const notionPreset: McpServerDialogPreset = {
  displayName: "Notion",
  serverName: "notion",
  endpointUrl: "https://mcp.notion.com/mcp",
  documentationUrl: "https://www.notion.com/help/notion-mcp",
  accessSummary: "Notion shows the workspace and content access you approve.",
  permissions: ["Search and read approved pages and databases"],
};

const drivePreset: McpServerDialogPreset = {
  displayName: "Google Drive",
  serverName: "google-drive",
  endpointUrl: "https://drivemcp.googleapis.com/mcp/v1",
  documentationUrl: "https://developers.google.com/workspace/drive/api/guides/configure-mcp-server",
  accessSummary: "Google Drive uses the OAuth client you registered in Google Cloud.",
  permissions: ["Uses the Google Drive access granted during Google sign-in"],
  requiredManualOAuth: {
    issuer: "https://accounts.google.com",
    tokenEndpoint: "https://oauth2.googleapis.com/token",
  },
};

function Harness({
  onAdded,
}: {
  readonly onAdded: (name: string, config: McpServerConfig) => void;
}) {
  const servers = useMcpServerDialog({
    environmentId,
    names: new Set(),
    onAdded,
  });
  return (
    <>
      <button type="button" onClick={() => servers.addPreset(notionPreset)}>
        Open Notion setup
      </button>
      <button type="button" onClick={() => servers.addPreset(drivePreset)}>
        Open Google Drive setup
      </button>
      {servers.dialog}
    </>
  );
}

function resetCommands() {
  save.mockClear();
  signOut.mockClear();
}

describe("guided MCP server setup", () => {
  it("shows Google Drive's endpoint, access, and documentation, and cancellation saves nothing", async () => {
    resetCommands();
    const onAdded = vi.fn();
    await using screen = await render(<Harness onAdded={onAdded} />);

    await userEvent.click(screen.getByRole("button", { name: "Open Google Drive setup" }));
    const dialog = page.getByRole("dialog", { name: "Add Google Drive to Stego" });
    await expect.element(dialog).toBeVisible();
    await expect.element(dialog.getByText("https://drivemcp.googleapis.com/mcp/v1")).toBeVisible();
    await expect
      .element(dialog.getByText("Uses the Google Drive access granted during Google sign-in"))
      .toBeVisible();
    await expect.element(dialog.getByRole("button", { name: "Open documentation" })).toBeVisible();
    await expect
      .element(dialog.getByLabelText("Name", { exact: true }))
      .toHaveValue("google-drive");
    await expect
      .element(dialog.getByLabelText("URL", { exact: true }))
      .toHaveValue("https://drivemcp.googleapis.com/mcp/v1");
    await expect.element(dialog.getByLabelText("Client ID", { exact: true })).toHaveValue("");
    await expect.element(dialog.getByLabelText("Client secret", { exact: true })).toHaveValue("");
    await expect
      .element(dialog.getByLabelText("Issuer, if not the server's own", { exact: true }))
      .toHaveValue("https://accounts.google.com");
    await expect
      .element(
        dialog.getByLabelText("Token endpoint, if not on the issuer's address", { exact: true }),
      )
      .toHaveValue("https://oauth2.googleapis.com/token");

    const cancel = dialog.getByRole("button", { name: "Cancel" });
    await act(() => (cancel.element() as HTMLElement).focus());
    await userEvent.keyboard("{Enter}");
    await expect.element(dialog).not.toBeInTheDocument();
    expect(save).not.toHaveBeenCalled();
    expect(signOut).not.toHaveBeenCalled();
    expect(onAdded).not.toHaveBeenCalled();
  });

  it("requires Google Drive's manual client ID and secret before saving them securely", async () => {
    resetCommands();
    const onAdded = vi.fn();
    await using screen = await render(<Harness onAdded={onAdded} />);

    await userEvent.click(screen.getByRole("button", { name: "Open Google Drive setup" }));
    const dialog = page.getByRole("dialog", { name: "Add Google Drive to Stego" });
    const add = dialog.getByRole("button", { name: "Add server and sign in" });
    await act(() => (add.element() as HTMLElement).focus());
    await userEvent.keyboard("{Enter}");

    await expect.element(dialog.getByText("Enter the client ID you registered.")).toBeVisible();
    await expect.element(dialog.getByText("Enter the client secret you registered.")).toBeVisible();
    expect(save).not.toHaveBeenCalled();

    await userEvent.fill(dialog.getByLabelText(/Client ID/), "drive-client");
    await act(() => (add.element() as HTMLElement).focus());
    await userEvent.keyboard("{Enter}");
    await expect.element(dialog.getByText("Enter the client secret you registered.")).toBeVisible();
    expect(save).not.toHaveBeenCalled();

    await userEvent.fill(dialog.getByLabelText(/Client secret/), "drive-secret");
    await act(() => (add.element() as HTMLElement).focus());
    await userEvent.keyboard("{Enter}");

    await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    const expectedConfig: McpServerConfig = {
      enabled: true,
      transport: {
        type: "http",
        url: "https://drivemcp.googleapis.com/mcp/v1",
        headers: [],
        oauth: {
          clientId: "drive-client",
          issuer: "https://accounts.google.com",
          tokenEndpoint: "https://oauth2.googleapis.com/token",
          clientSecret: { value: "drive-secret", sensitive: true },
        },
      },
    };
    expect(save).toHaveBeenCalledWith({
      environmentId,
      input: { patch: { mcpServers: { "google-drive": expectedConfig } } },
    });
    expect(signOut).not.toHaveBeenCalled();
    expect(onAdded).toHaveBeenCalledExactlyOnceWith("google-drive", expectedConfig);
    await expect.element(dialog).not.toBeInTheDocument();
  });

  it("keeps Notion on the existing automatic sign-in setup", async () => {
    resetCommands();
    const onAdded = vi.fn();
    await using screen = await render(<Harness onAdded={onAdded} />);

    await userEvent.click(screen.getByRole("button", { name: "Open Notion setup" }));
    const dialog = page.getByRole("dialog", { name: "Add Notion to Stego" });
    const add = dialog.getByRole("button", { name: "Add server and sign in" });
    await act(() => (add.element() as HTMLElement).focus());
    await userEvent.keyboard("{Enter}");

    await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    const expectedConfig: McpServerConfig = {
      enabled: true,
      transport: { type: "http", url: "https://mcp.notion.com/mcp", headers: [] },
    };
    expect(save).toHaveBeenCalledWith({
      environmentId,
      input: { patch: { mcpServers: { notion: expectedConfig } } },
    });
    expect(signOut).not.toHaveBeenCalled();
    expect(onAdded).toHaveBeenCalledTimes(1);
    expect(onAdded.mock.calls[0]).toEqual(["notion", expectedConfig]);
    await expect.element(dialog).not.toBeInTheDocument();
  });
});
