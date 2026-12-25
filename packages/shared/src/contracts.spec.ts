import { describe, expect, it } from 'vitest';
import { httpsUrl, isHttpsUrl, postUpsertInput, slugify } from './index';

describe('postUpsertInput', () => {
  it('rejects a post with no translations', () => {
    const r = postUpsertInput.safeParse({
      slug: 'ok', status: 'draft', isFeatured: false, categoryIds: [], translations: {},
    });
    expect(r.success).toBe(false);
  });
  it('accepts a post with one translation', () => {
    const r = postUpsertInput.safeParse({
      slug: 'my-post', status: 'published', isFeatured: true, categoryIds: [1],
      translations: { sk: { title: 'Ahoj', content: '# md' } },
    });
    expect(r.success).toBe(true);
  });
  it('rejects bad slug', () => {
    expect(postUpsertInput.safeParse({
      slug: 'Bad Slug!', status: 'draft', isFeatured: false, categoryIds: [], translations: { sk: { title: 't', content: 'c' } },
    }).success).toBe(false);
  });
});

describe('slugify', () => {
  it('strips diacritics and spaces', () => {
    expect(slugify('Môj Nový Článok!')).toBe('moj-novy-clanok');
  });
});

const basePost = {
  slug: 'my-post', status: 'draft' as const, isFeatured: false, categoryIds: [],
  translations: { sk: { title: 't', content: 'c' } },
};

describe('projectUrl', () => {
  it('accepts https urls and trims them', () => {
    const r = postUpsertInput.safeParse({ ...basePost, projectUrl: '  https://one-light-day.carnaby.sk/  ' });
    expect(r.success && r.data.projectUrl).toBe('https://one-light-day.carnaby.sk/');
  });
  it('is optional', () => {
    expect(postUpsertInput.safeParse(basePost).success).toBe(true);
  });
  it.each(['http://example.com/', 'javascript:alert(1)', 'data:text/html,x', 'ftp://example.com/', 'example.com', ''])('rejects %s', (value) => {
    expect(postUpsertInput.safeParse({ ...basePost, projectUrl: value }).success).toBe(false);
  });
  it('rejects urls longer than 2048 characters', () => {
    expect(httpsUrl.safeParse(`https://example.com/${'a'.repeat(2050)}`).success).toBe(false);
  });
  it('explains the problem in Slovak', () => {
    const r = httpsUrl.safeParse('http://example.com/');
    expect(r.success).toBe(false);
    if (!r.success) expect(r.error.issues[0]?.message).toBe('Odkaz musí byť adresa https://.');
  });
});

describe('isHttpsUrl', () => {
  it('detects https urls', () => {
    expect(isHttpsUrl('https://a.sk/x')).toBe(true);
    expect(isHttpsUrl('http://a.sk/x')).toBe(false);
    expect(isHttpsUrl('mailto:a@a.sk')).toBe(false);
    expect(isHttpsUrl('nope')).toBe(false);
  });
});
