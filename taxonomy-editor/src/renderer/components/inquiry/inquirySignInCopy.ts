// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/719: Design's copy (p/25#201) for an anonymous visitor on Ask a Question, verbatim. The server refuses
// anonymous asks by design (403 anon_route_blocked), so the page offers sign-in instead of the action.

/** In place of the example questions. */
export const INQUIRY_ANON_NOTICE = 'Sign in to ask your own questions. You can read questions others have shared in Community.';

/** t/1187: in the New question dialog when an anonymous visitor presses Ask. Wording by Design (p/25#485); it states what inquiryDraft.ts does (this browser's localStorage, dropped after an hour). */
export const INQUIRY_ANON_SUBMIT_LINE = 'Sign in to ask this question. Your question is saved in this browser for an hour and will be in the box when you come back signed in.';

/** In the New question dialog when the server refuses an ask as anonymous (a session that ended while it was open). */
export const INQUIRY_SESSION_ENDED_LINE = 'Your session has ended. Sign in to ask a question.';
