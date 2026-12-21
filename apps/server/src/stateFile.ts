import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

/**
 * What a store does with its state file when something goes wrong. Saves clean up after
 * themselves, so the temporary files removed here were left by earlier saves that did not, and
 * nothing in progress is named this way.
 */

/** Removes what interrupted saves of `file` left next to it; another file's are left alone. */
export const removeStaleTempFiles = Effect.fn("StateFile.removeStaleTempFiles")(function* (
  file: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = path.dirname(file);
  const prefix = `${path.basename(file)}.tmp-`;
  const names = yield* fs.readDirectory(directory).pipe(Effect.orElseSucceed((): string[] => []));
  yield* Effect.forEach(
    names.filter((name) => name.startsWith(prefix)),
    (name) => fs.remove(path.join(directory, name)).pipe(Effect.ignore({ log: true })),
    { discard: true },
  );
});

/** Renames a file that could not be read, so that the next save cannot overwrite what it holds. */
export const setAsideUnreadable = Effect.fn("StateFile.setAsideUnreadable")(function* (
  fs: FileSystem.FileSystem,
  file: string,
) {
  const at = yield* Clock.currentTimeMillis;
  yield* fs.rename(file, `${file}.unreadable-${at}`).pipe(Effect.ignore({ log: true }));
});
