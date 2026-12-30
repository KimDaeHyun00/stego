import * as NodeSqliteClient from "@stego-dev/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * A database file with the server's journal and sync settings.
 * SQLite's defaults sync the disk on every write.
 */
export const layerDatabaseFile = (filename: string) =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`PRAGMA journal_mode = WAL;`;
      yield* sql`PRAGMA synchronous = NORMAL;`;
    }),
  ).pipe(Layer.provideMerge(NodeSqliteClient.layer({ filename })));
