// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1514 (Design t/1518 §1, found in the live run): the bridge hands over an ActionableError's whole message; the user sees one plain line.

import { describe, it, expect } from 'vitest';
import { plainOllamaError } from './useAvailableModels';

const block = (error: string) => `Goal: List the models on an Ollama server Error: ${error} Location: modelDiscovery.listOllamaModels Resolve: 1. Check the server is running (ollama serve) and the URL is right 2. For another machine, start Ollama with OLLAMA_HOST=0.0.0.0`;

describe('plainOllamaError', () => {
  it('keeps only the Error part of the bridge message and names the cause plainly', () => {
    expect(plainOllamaError(block("Can't reach Ollama at http://192.168.1.20:11434: net::ERR_CONNECTION_REFUSED")))
      .toBe("Can't reach Ollama at http://192.168.1.20:11434: connection refused.");
    expect(plainOllamaError(block("Can't reach Ollama at http://h:11434: net::ERR_CONNECTION_TIMED_OUT"))).toBe("Can't reach Ollama at http://h:11434: timed out.");
    expect(plainOllamaError(block("Can't reach Ollama at https://h: net::ERR_NAME_NOT_RESOLVED"))).toBe("Can't reach Ollama at https://h: not found.");
    expect(plainOllamaError(block("Can't reach Ollama at https://h: net::ERR_CERT_AUTHORITY_INVALID"))).toBe("Can't reach Ollama at https://h: certificate error.");
    expect(plainOllamaError(block("Can't reach Ollama at http://127.0.0.1:9: net::ERR_UNSAFE_PORT"))).toBe("Can't reach Ollama at http://127.0.0.1:9: that port is blocked.");
  });
  it('an unknown code reads as words, not as a Chromium constant', () => {
    expect(plainOllamaError(block("Can't reach Ollama at http://h: net::ERR_SOMETHING_NEW"))).toBe("Can't reach Ollama at http://h: something new.");
  });
  it('a plain one-line message passes through, and credentials in the address are removed', () => {
    expect(plainOllamaError("Can't reach Ollama at http://bob:secret@h:11434: connection refused")).toBe("Can't reach Ollama at http://h:11434: connection refused.");
  });
  it("another error (not Ollama) keeps its own sentence, without the Goal/Location/Resolve scaffolding", () => {
    const out = plainOllamaError(block("http://h:11434 answered, but it doesn't look like Ollama (no model list)."));
    expect(out).toBe("http://h:11434 answered, but it doesn't look like Ollama (no model list).");
    expect(out).not.toMatch(/Goal|Location|Resolve/);
  });
});
