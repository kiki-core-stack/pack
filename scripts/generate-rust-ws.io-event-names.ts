#!/usr/bin/env node

import { Path } from '@kikiutils/shared/classes/path';
import {
    constantCase,
    snakeCase,
} from 'es-toolkit';
import {
    objectEntries,
    objectKeys,
} from 'ts-extras';

// @ts-expect-error Node's type stripping needs the `.ts` extension, which this tsconfig does not allow.
import * as WsIoEventNames from '../src/constants/ws.io-event-names.ts';

const eventNamesByZone: Record<string, Record<string, string>> = WsIoEventNames;
const eventNamesByValue = new Map<string, string>();
for (const [zone, names] of objectEntries(eventNamesByZone)) {
    for (const [key, value] of objectEntries(names)) {
        const eventName = `${zone}.${key}`;
        const existingEventName = eventNamesByValue.get(value);
        if (existingEventName !== undefined) {
            throw new Error(`WS.IO event key collision: "${value}" is used by ${existingEventName} and ${eventName}`);
        }

        eventNamesByValue.set(value, eventName);
    }
}

// Written into the sibling pack-rs checkout. The checks guard the deletion below: it only ever removes `.rs` files of a real (non-symlinked) pack-rs directory.
const packRsPath = new Path(import.meta.dirname, '..', '..', 'pack-rs');
const outputDirPath = packRsPath.join('src', 'constants', 'ws_io_event_names');
for (const path of [
    packRsPath.join('Cargo.toml'),
    packRsPath.join('src', 'constants', 'mod.rs'),
]) {
    // `lstat` rather than `isFile()`, which follows symlinks.
    if (!(await path.lstat({ throwIfNoEntry: false }))?.isFile()) throw new Error(`${path.toString()} not found; is pack-rs cloned next to pack?`);
}

for (const path of [
    packRsPath,
    packRsPath.join('src'),
    packRsPath.join('src', 'constants'),
    outputDirPath,
]) {
    if (await path.isSymbolicLink()) throw new Error(`${path.toString()} is a symlink`);
}

function toRustSource(lines: string[]) {
    const header = '// Generated from pack\'s src/constants/ws.io-event-names.ts by its pre-commit hook; edit there.';
    return lines.length ? `${header}\n\n${lines.join('\n')}\n` : `${header}\n`;
}

await outputDirPath.mkdir({ recursive: true });
const staleEntries = await outputDirPath.readdir({ withFileTypes: true });
const unexpectedEntry = staleEntries.find((entry) => !entry.isFile() || !entry.name.endsWith('.rs'));
if (unexpectedEntry) throw new Error(`Unexpected entry in ${outputDirPath.toString()}: ${unexpectedEntry.name}`);
await Promise.all(staleEntries.map(async (entry) => await outputDirPath.join(entry.name).rm()));

await Promise.all(
    objectEntries(eventNamesByZone).map(async ([zone, names]) => {
        const fileName = `${snakeCase(zone)}.rs`;
        const fileContentLines = objectEntries(names).map(
            ([key, value]) => `pub const ${constantCase(key)}: &str = "${value}";`,
        );

        return await outputDirPath.join(fileName).writeFile(toRustSource(fileContentLines));
    }),
);

await outputDirPath.join('mod.rs').writeFile(toRustSource(objectKeys(eventNamesByZone).sort().map((zone) => `pub mod ${snakeCase(zone)};`)));
