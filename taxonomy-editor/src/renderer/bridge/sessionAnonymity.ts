// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1510: whether this session is a guest, readable synchronously where an error line is chosen (utils/errorMessages.ts has
// no hook to ask). App's bootstrap sets it from the same memoised check it already runs (api.checkAnonymousSession, which
// resolves false, signed in, when the check fails). Until it is set the session counts as a guest: the guest wording is
// the safe one before we know (it never tells a signed-in visitor something false about a key they cannot add).
let anonymous = true;

export function setSessionAnonymous(value: boolean): void { anonymous = value; }
export function isSessionAnonymous(): boolean { return anonymous; }
