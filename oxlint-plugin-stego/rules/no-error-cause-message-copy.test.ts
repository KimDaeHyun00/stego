import { assert, describe } from "@effect/vitest";

import { createOxlintRuleHarness } from "../test/utils.ts";

const rule = createOxlintRuleHarness("stego/no-error-cause-message-copy");

describe("stego/no-error-cause-message-copy", () => {
  rule.valid(
    "allows message getters built from structured attributes",
    `
      export class LoadError extends Error {
        readonly path: string;
        override readonly cause: unknown;
        constructor(path: string, cause: unknown) {
          super();
          this.path = path;
          this.cause = cause;
        }
        override get message(): string {
          return \`Failed to load \${this.path}.\`;
        }
      }
    `,
  );

  rule.valid(
    "allows reading this.cause.message outside get message()",
    `
      export class WrapperError extends Error {
        override readonly cause: unknown;
        constructor(cause: unknown) {
          super("wrapped");
          this.cause = cause;
        }
        get causeSummary(): string {
          return this.cause instanceof Error ? this.cause.message : "";
        }
        format(): string {
          return this.cause instanceof Error ? this.cause.message : "";
        }
      }
    `,
  );

  rule.valid(
    "allows reading message from a non-cause field",
    `
      export class DetailError extends Error {
        readonly detail: { readonly message: string };
        constructor(detail: { readonly message: string }) {
          super();
          this.detail = detail;
        }
        override get message(): string {
          return this.detail.message;
        }
      }
    `,
  );

  rule.invalid(
    "reports direct this.cause.message access inside override get message()",
    `
      export class WrappedError extends Error {
        override readonly cause: unknown;
        constructor(cause: unknown) {
          super();
          this.cause = cause;
        }
        override get message(): string {
          return this.cause instanceof Error ? this.cause.message : "failed";
        }
      }
    `,
    (output) => {
      assert.match(output, /Do not copy this\.cause\.message/);
    },
  );

  rule.invalid(
    "reports optional chaining and cast access inside get message()",
    `
      export class CastWrappedError extends Error {
        override readonly cause: unknown;
        constructor(cause: unknown) {
          super();
          this.cause = cause;
        }
        get message(): string {
          return (this.cause as Error)?.message ?? "failed";
        }
      }
    `,
    (output) => {
      assert.match(output, /Effect formats the cause chain cleanly/);
    },
  );

  rule.invalid(
    "reports this.cause.message inside an arrow function within get message()",
    `
      export class NestedArrowError extends Error {
        override readonly cause: unknown;
        constructor(cause: unknown) {
          super();
          this.cause = cause;
        }
        override get message(): string {
          const read = () => (this.cause instanceof Error ? this.cause.message : "");
          return \`failed: \${read()}\`;
        }
      }
    `,
  );
});
