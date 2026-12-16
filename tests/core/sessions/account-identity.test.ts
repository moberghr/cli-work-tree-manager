import { describe, expect, it } from 'vitest';
import { differentLogins, identityText, loginWord, sameLoginAs } from '../../../src/core/sessions/account-identity.js';

/** Who an account is, and what follows from it (account-identity.ts): the login word shown, the same-login rule. */

const ana = { email: 'ana@example.com', organization: 'Acme' };

describe('loginWord', () => {
  it('what was checked wins: logged in, or not — whatever the identity says', () => {
    expect(loginWord(true)).toBe('logged in');
    expect(loginWord(true, ana)).toBe('logged in');
    expect(loginWord(false)).toBe('not logged in');
    // A file that still names someone is not a login: it never turns "not logged in" around.
    expect(loginWord(false, ana)).toBe('not logged in');
  });

  it("can't tell (macOS): logged in when it is known who, else unknown", () => {
    expect(loginWord(null)).toBe('unknown');
    expect(loginWord(null, {})).toBe('unknown');
    expect(loginWord(null, null)).toBe('unknown');
    expect(loginWord(null, ana)).toBe('logged in');
    expect(loginWord(null, { organization: 'Acme' })).toBe('logged in');
  });
});

describe('identityText', () => {
  it('email and organisation, either alone, or nothing', () => {
    expect(identityText(ana)).toBe('ana@example.com · Acme');
    expect(identityText({ email: 'ana@example.com' })).toBe('ana@example.com');
    expect(identityText({ organization: 'Acme' })).toBe('Acme');
    expect(identityText({})).toBe('');
    expect(identityText(undefined)).toBe('');
  });
});

describe('sameLoginAs', () => {
  it('two accounts with the same email and organisation name each other', () => {
    const accounts = [
      { name: 'default', identity: ana },
      { name: 'kvika', identity: { ...ana } },
      { name: 'admin', identity: { email: 'ana@admin.example', organization: 'Admin' } },
    ];
    expect(sameLoginAs('default', accounts)).toBe('kvika');
    expect(sameLoginAs('kvika', accounts)).toBe('default');
    expect(sameLoginAs('admin', accounts)).toBeNull();
  });

  it('the email compares case-blind; the first other one is named when there are several', () => {
    const accounts = [
      { name: 'default', identity: ana },
      { name: 'b', identity: { email: 'Ana@Example.com ', organization: 'acme' } },
      { name: 'c', identity: ana },
    ];
    expect(sameLoginAs('c', accounts)).toBe('default');
    expect(sameLoginAs('b', accounts)).toBe('default');
    expect(sameLoginAs('default', accounts)).toBe('b');
  });

  it('the same email in another organisation is another login', () => {
    const accounts = [
      { name: 'default', identity: ana },
      { name: 'other', identity: { email: ana.email, organization: 'Other' } },
      { name: 'bare', identity: { email: ana.email } },
    ];
    expect(sameLoginAs('default', accounts)).toBeNull();
    expect(sameLoginAs('other', accounts)).toBeNull();
    expect(sameLoginAs('bare', accounts)).toBeNull();
  });

  it('no organisation on both counts as the same', () => {
    const accounts = [
      { name: 'default', identity: { email: ana.email } },
      { name: 'again', identity: { email: ana.email } },
    ];
    expect(sameLoginAs('default', accounts)).toBe('again');
  });

  it('an account whose email is not known matches nothing, and nothing matches it', () => {
    const accounts = [
      { name: 'default' },
      { name: 'b' },
      { name: 'c', identity: { organization: 'Acme' } },
      { name: 'd', identity: { organization: 'Acme' } },
    ];
    expect(sameLoginAs('default', accounts)).toBeNull();
    expect(sameLoginAs('c', accounts)).toBeNull();
    expect(sameLoginAs('nobody', accounts)).toBeNull();
  });
});

describe('differentLogins', () => {
  it('both known and not the same email and organisation; unknown: false (nothing claimed)', () => {
    expect(differentLogins({ email: 'a@x.hr', organization: 'M' }, { email: 'b@x.hr', organization: 'M' })).toBe(true);
    expect(differentLogins({ email: 'a@x.hr', organization: 'M' }, { email: 'A@x.hr', organization: 'm' })).toBe(false);
    expect(differentLogins({ email: 'a@x.hr', organization: 'M' }, { email: 'a@x.hr', organization: 'N' })).toBe(true);
    expect(differentLogins({ email: 'a@x.hr' }, { organization: 'M' })).toBe(false);
    expect(differentLogins(undefined, { email: 'a@x.hr' })).toBe(false);
  });
});
