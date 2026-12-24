// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3126: the debate store's view of the one seat list (topic/seats.ts), read at call time under the document's topic.

import { seatKeys, topicSeats, type Seat, type SeatKey } from '../../../topic/seats';
import { storeTopic } from './storeTopic';

export type { SeatKey };

/** The seats of this document's topic, in debate order. */
export const storeSeats = (): readonly Seat[] => topicSeats(storeTopic());

/** Their keys. For the built-in AI topic these are AI_POVERS. */
export const storeSeatKeys = (): readonly SeatKey[] => seatKeys(storeTopic());

/** The node-id prefix of a seat ('acc-'). */
export const storeNodePrefixes = (): readonly string[] => storeSeats().map((seat) => `${seat.prefix}-`);
export const storeNodePrefix = (key: string): string => `${storeSeats().find((seat) => seat.key === key)?.prefix ?? key}-`;
