export const filePopulateSelectFields: readonly string[] = [
    '-_id',
    'extension',
    'hash',
];

export const fileLookupProjection: Readonly<Record<string, boolean>> = {
    _id: false,
    extension: true,
    hash: true,
};
