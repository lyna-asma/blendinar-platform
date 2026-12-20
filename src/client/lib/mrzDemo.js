const WEIGHTS = [7, 3, 1];

function charValue(ch) {
  if (ch >= '0' && ch <= '9') return ch.charCodeAt(0) - 48;
  if (ch >= 'A' && ch <= 'Z') return ch.charCodeAt(0) - 55;
  return 0;
}

function computeCheckDigit(input) {
  let sum = 0;
  for (let i = 0; i < input.length; i++) {
    sum += charValue(input[i]) * WEIGHTS[i % 3];
  }
  return String(sum % 10);
}

function cleanMrzToken(text) {
  return String(text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z ]/g, ' ')
    .trim()
    .replace(/\s+/g, '<');
}

/**
 * Generates a syntactically valid 2-line ICAO TD3 sample passport MRZ for local demo testing.
 * The backend always performs authoritative check-digit, expiry, name match, and duplicate-hash validation.
 */
export function buildSampleTd3Mrz({
  fullName = 'AMIRA BENALI',
  issuingCountry = 'FRA',
  passportNumber = null,
} = {}) {
  const parts = String(fullName || 'AMIRA BENALI')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const surname = cleanMrzToken(parts.length > 1 ? parts[parts.length - 1] : parts[0] || 'TOURIST');
  const given = cleanMrzToken(parts.length > 1 ? parts.slice(0, -1).join(' ') : 'AMIRA');
  const nameField = `${surname}<<${given}`.slice(0, 39).padEnd(39, '<');
  const country = cleanMrzToken(issuingCountry).replace(/</g, '').slice(0, 3).padEnd(3, 'X');

  const rand = String(Math.floor(100000 + Math.random() * 899999));
  const rawDocNum = (passportNumber || `DM${rand}`).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 9);
  const docNum = rawDocNum.padEnd(9, '<');
  const docCheck = computeCheckDigit(docNum);

  const dob = '950615';
  const dobCheck = computeCheckDigit(dob);
  const sex = 'F';
  const expiry = '321231';
  const expiryCheck = computeCheckDigit(expiry);
  const personal = ''.padEnd(14, '<');
  const personalCheck = computeCheckDigit(personal);
  const composite = computeCheckDigit(
    `${docNum}${docCheck}${dob}${dobCheck}${expiry}${expiryCheck}${personal}${personalCheck}`
  );

  const line1 = `P<${country}${nameField}`;
  const line2 = `${docNum}${docCheck}${country}${dob}${dobCheck}${sex}${expiry}${expiryCheck}${personal}${personalCheck}${composite}`;
  return { line1, line2, mrz: `${line1}\n${line2}` };
}
