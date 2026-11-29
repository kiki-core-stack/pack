import { Buffer } from 'node:buffer';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import sharp from 'sharp';
import {
    describe,
    it,
} from 'vitest';

import {
    autoConvertAnimatedImageToWebp,
    convertImage,
} from '../../src/utils/image';

const imageJpgPath = join(__dirname, 'image.jpg');
const imageGifPath = join(__dirname, 'image.gif');

// Tests
describe('autoConvertAnimatedImageToWebp', () => {
    it('should correctly convert JPG image File directly to webp', async ({ expect }) => {
        const buffer = await readFile(imageJpgPath);
        const resultBuffer = await autoConvertAnimatedImageToWebp({ image: new File([buffer], 'image.jpg', { type: 'image/jpeg' }) });

        expect(Buffer.isBuffer(resultBuffer)).toBe(true);
        const metadata = await sharp(resultBuffer).metadata();
        expect(metadata.format).toBe('webp');
    });

    it('should correctly process GIF animated type into animated webp', async ({ expect }) => {
        const buffer = await readFile(imageGifPath);

        const resultBuffer = await autoConvertAnimatedImageToWebp({
            image: {
                buffer,
                type: 'image/gif',
            },
        });

        expect(Buffer.isBuffer(resultBuffer)).toBe(true);
        const metadata = await sharp(resultBuffer).metadata();
        expect(metadata.format).toBe('webp');
        expect(metadata.pages).toBeGreaterThan(1);
    });
});

describe('convertImage', () => {
    it('should auto-orient images using EXIF orientation and strip orientation metadata', async ({ expect }) => {
        const buffer = await sharp({
            create: {
                background: 'red',
                channels: 3,
                height: 3,
                width: 2,
            },
        })
            .jpeg()
            .withMetadata({ orientation: 6 })
            .toBuffer();

        const inputMetadata = await sharp(buffer).metadata();
        expect(inputMetadata.orientation).toBe(6);

        const resultBuffer = await convertImage({
            format: 'png',
            image: buffer,
        });

        const metadata = await sharp(resultBuffer).metadata();

        expect(metadata.format).toBe('png');
        expect(metadata.width).toBe(3);
        expect(metadata.height).toBe(2);
        expect(metadata.orientation).toBeUndefined();
    });

    it('should allow disabling EXIF auto-orientation through input options', async ({ expect }) => {
        const buffer = await sharp({
            create: {
                background: 'red',
                channels: 3,
                height: 3,
                width: 2,
            },
        })
            .jpeg()
            .withMetadata({ orientation: 6 })
            .toBuffer();

        const resultBuffer = await convertImage({
            format: 'png',
            image: buffer,
            inputOptions: { autoOrient: false },
        });

        const metadata = await sharp(resultBuffer).metadata();

        expect(metadata.format).toBe('png');
        expect(metadata.width).toBe(2);
        expect(metadata.height).toBe(3);
        expect(metadata.orientation).toBeUndefined();
    });

    it('should convert to webp by default and apply resize options', async ({ expect }) => {
        const buffer = await readFile(imageJpgPath);

        const resultBuffer = await convertImage({
            image: buffer,
            resizeOptions: { width: 16 },
        });

        const metadata = await sharp(resultBuffer).metadata();
        expect(metadata.format).toBe('webp');
        expect(metadata.width).toBe(16);
    });
});
