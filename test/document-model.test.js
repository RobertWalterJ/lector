import { describe, it, expect } from 'vitest';
import { buildDocument } from '../src/playback/document-model.js';

describe('buildDocument', () => {
  it('reads a numbered heading as one sentence', () => {
    const doc = buildDocument([
      { id: 0, type: 'heading', level: 4, text: '3. Entrenching Municipalities in the Federal Constitution' },
      { id: 1, type: 'paragraph', text: 'First sentence. Second sentence.' },
    ]);
    expect(doc.sentences[0].text).toBe('3. Entrenching Municipalities in the Federal Constitution');
    expect(doc.sentences).toHaveLength(3);
    expect(doc.headings[0].sentenceIndex).toBe(0);
  });
});
