// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1986 (Quality, p/418#15 minor): isAuthRefusalError is true only for an object carrying httpStatus 401 or 403.

import { describe, it, expect } from 'vitest';
import { isAuthRefusalError } from '../sourceAccess';

describe('isAuthRefusalError', () => {
  it.each([[null], [undefined], ['403'], [403], [401], [true], [false]])('is false for the non-object %s', (value) => {
    expect(isAuthRefusalError(value)).toBe(false);
  });

  it.each([[{}], [[]], [new Error('403')], [{ httpStatus: '403' }], [{ httpStatus: 500 }], [{ httpStatus: 404 }], [{ status: 403 }]])('is false for %j without a 401 or 403 httpStatus', (value) => {
    expect(isAuthRefusalError(value)).toBe(false);
  });

  it.each([401, 403])('is true for an error with httpStatus %i', (status) => {
    expect(isAuthRefusalError(Object.assign(new Error('refused'), { httpStatus: status }))).toBe(true);
    expect(isAuthRefusalError({ httpStatus: status })).toBe(true);
  });
});
