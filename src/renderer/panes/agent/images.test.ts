import { describe, expect, it } from 'vitest';
import { fitWithin, isSupportedImage, roomLeft } from './images.js';

describe('image helpers', () => {
  it('scales the longest side down and keeps the aspect ratio', () => {
    expect(fitWithin(3136, 1568, 1568)).toEqual({ w: 1568, h: 784 });
    expect(fitWithin(1000, 4000, 1568)).toEqual({ w: 392, h: 1568 });
  });
  it('never scales up', () => {
    expect(fitWithin(300, 200, 1568)).toEqual({ w: 300, h: 200 });
  });
  it('accepts only the formats the CLIs take', () => {
    expect(isSupportedImage('image/png')).toBe(true);
    expect(isSupportedImage('image/heic')).toBe(false);
    expect(isSupportedImage('')).toBe(false);
  });
  it('counts the room left for attachments', () => {
    expect(roomLeft(0)).toBe(20);
    expect(roomLeft(19)).toBe(1);
    expect(roomLeft(25)).toBe(0);
  });
});
