window.BidayaAccountIdentity = Object.freeze({
  normalizeName(value) {
    return String(value ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
  },

  parseLoginIdentifier(value) {
    const identifier = String(value ?? '').trim();
    const separated = identifier.match(/^([^|+]+)[|+](.+)$/)
      || identifier.match(/^(\S+)\s+(.+)$/);
    const unitNumber = (separated ? separated[1] : identifier).trim();
    const accountName = separated ? separated[2].trim().replace(/\s+/g, ' ') : '';
    if (!/^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,30}[A-Za-z0-9])?$/.test(unitNumber)) return null;
    if (separated && accountName.length < 2) return null;
    return { unitNumber, accountName };
  },

  async familyAuthEmail(unitNumber, fullName) {
    const identity = `${String(unitNumber).trim().toLowerCase()}\u0000${this.normalizeName(fullName)}`;
    const digest = new Uint8Array(await crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(identity)
    ));
    const hex = Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
    return `member-${hex}@login.bedaya.invalid`;
  }
});
