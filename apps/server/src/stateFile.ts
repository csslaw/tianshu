import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";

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

// A failed backup does not imply that a later atomic rename over the original will fail.
export const openStateFile = Effect.fn("StateFile.open")(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const blocked = yield* Ref.make(false);

  const setAsideUnreadable = Effect.gen(function* () {
    const backup = `${file}.unreadable-${yield* Clock.currentTimeMillis}`;
    const moved = yield* Effect.gen(function* () {
      if ((yield* fs.stat(file)).type !== "File" || (yield* fs.exists(backup))) return false;
      yield* fs.rename(file, backup);
      return true;
    }).pipe(Effect.orElseSucceed(() => false));
    if (!moved) {
      yield* Ref.set(blocked, true);
      yield* Effect.logWarning(
        "Could not preserve state separately. Disk saves suspended until restart.",
        { file },
      );
    }
  });

  const write = Effect.fn("StateFile.write")(function* (contents: string) {
    if (yield* Ref.get(blocked)) return;
    yield* writeFileStringAtomically({ filePath: file, contents }).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
    );
  });
  return { read: fs.readFileString(file), setAsideUnreadable, write };
});
