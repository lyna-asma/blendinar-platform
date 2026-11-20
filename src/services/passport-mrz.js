import crypto from 'node:crypto';

const MRZ_LINE_REGEX = /^[A-Z0-9<]{44}$/;
const ICAO_WEIGHTS = [7, 3, 1];
const VALID_SEX_CODES = ['M', 'F', 'X', '<'];

function createMrzError(message, statusCode = 400) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function getIcaoCharValue(ch) {
  if (ch === '<') {
    return 0;
  }
  const code = ch.charCodeAt(0);
  if (code >= 48 && code <= 57) {
    return code - 48;
  }
  if (code >= 65 && code <= 90) {
    return code - 55;
  }
  throw createMrzError('Invalid MRZ character', 400);
}

/**
 * Compute ICAO 9303 check digit using weights [7, 3, 1] modulo 10.
 */
export function computeMrzCheckDigit(value) {
  if (typeof value !== 'string') {
    throw createMrzError('MRZ field must be a string', 400);
  }
  let sum = 0;
  for (let i = 0; i < value.length; i += 1) {
    sum += getIcaoCharValue(value[i]) * ICAO_WEIGHTS[i % 3];
  }
  return String(sum % 10);
}

function formatDateToYYMMDD(inputDate) {
  if (inputDate instanceof Date) {
    if (Number.isNaN(inputDate.getTime())) {
      throw createMrzError('Invalid date input for MRZ', 400);
    }
    const yy = String(inputDate.getUTCFullYear() % 100).padStart(2, '0');
    const mm = String(inputDate.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(inputDate.getUTCDate()).padStart(2, '0');
    return `${yy}${mm}${dd}`;
  }

  if (typeof inputDate === 'string') {
    const trimmed = inputDate.trim();
    if (/^\d{6}$/.test(trimmed)) {
      return trimmed;
    }
    const isoMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
    if (isoMatch) {
      return `${isoMatch[1].slice(-2)}${isoMatch[2]}${isoMatch[3]}`;
    }
  }

  throw createMrzError('Invalid date format for MRZ builder', 400);
}

function toMrzToken(raw) {
  return String(raw ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '<')
    .replace(/^<+|<+$/g, '');
}

/**
 * Build a valid 2-line (44-char) ICAO TD3 passport MRZ with valid check digits.
 */
export function buildValidTd3Mrz({
  documentCode = 'P<',
  issuingCountry = 'UTO',
  surname = 'ERIKSSON',
  givenNames = 'ANNA MARIA',
  passportNumber = 'L898902C3',
  nationality = issuingCountry,
  birthDate = '900101',
  sex = 'F',
  expiryDate,
  optionalData = '',
  personalNumber,
  useFillerForEmptyOptionalCheck = true,
} = {}) {
  const defaultExpiry = (() => {
    const future = new Date();
    future.setUTCFullYear(future.getUTCFullYear() + 5);
    return future;
  })();

  const docCodeField = String(documentCode).toUpperCase().padEnd(2, '<').slice(0, 2);
  const countryField = toMrzToken(issuingCountry).padEnd(3, '<').slice(0, 3);
  const surnameToken = toMrzToken(surname);
  const givenToken = toMrzToken(givenNames);
  const nameRaw = givenToken ? `${surnameToken}<<${givenToken}` : surnameToken;
  const nameField = nameRaw.padEnd(39, '<').slice(0, 39);
  const mrzLine1 = `${docCodeField}${countryField}${nameField}`;

  const docNumField = toMrzToken(passportNumber).padEnd(9, '<').slice(0, 9);
  const docNumCheck = computeMrzCheckDigit(docNumField);
  const natField = toMrzToken(nationality).padEnd(3, '<').slice(0, 3);
  const birthYYMMDD = formatDateToYYMMDD(birthDate);
  const birthCheck = computeMrzCheckDigit(birthYYMMDD);
  const sexField = String(sex || '<').toUpperCase().slice(0, 1);
  const expiryYYMMDD = formatDateToYYMMDD(expiryDate ?? defaultExpiry);
  const expiryCheck = computeMrzCheckDigit(expiryYYMMDD);

  const rawOptional = optionalData !== '' ? optionalData : (personalNumber ?? '');
  const optionalField = toMrzToken(rawOptional).padEnd(14, '<').slice(0, 14);
  const optionalCheck =
    optionalField === '<'.repeat(14) && useFillerForEmptyOptionalCheck
      ? '<'
      : computeMrzCheckDigit(optionalField);

  const compositeInput = `${docNumField}${docNumCheck}${birthYYMMDD}${birthCheck}${expiryYYMMDD}${expiryCheck}${optionalField}${optionalCheck}`;
  const compositeCheck = computeMrzCheckDigit(compositeInput);
  const mrzLine2 = `${docNumField}${docNumCheck}${natField}${birthYYMMDD}${birthCheck}${sexField}${expiryYYMMDD}${expiryCheck}${optionalField}${optionalCheck}${compositeCheck}`;

  return {
    mrzLine1,
    mrzLine2,
    mrz: `${mrzLine1}\n${mrzLine2}`,
  };
}

/**
 * Normalize text for ICAO MRZ name comparison: NFD accent stripping, uppercase, split on non-alphanumerics.
 */
export function normalizeMrzNameTokens(rawText) {
  if (typeof rawText !== 'string') {
    return [];
  }
  return rawText
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .split(/[^A-Z0-9]+/)
    .filter((token) => token.length > 0);
}

/**
 * Returns true iff both token arrays are non-empty and every token in userName exists in MRZ name tokens.
 */
export function checkMrzNameMatch(userName, mrzNameField) {
  const userTokens = normalizeMrzNameTokens(userName);
  const mrzTokens = normalizeMrzNameTokens(mrzNameField);
  if (userTokens.length < 1 || mrzTokens.length < 1) {
    return false;
  }
  const mrzSet = new Set(mrzTokens);
  return userTokens.every((token) => mrzSet.has(token));
}

function parseMrzCalendarDate(yymmdd, pivotMode, nowDate, errorMessage) {
  if (!/^\d{6}$/.test(yymmdd)) {
    throw createMrzError(errorMessage, 400);
  }
  const yy = Number(yymmdd.slice(0, 2));
  const mm = Number(yymmdd.slice(2, 4));
  const dd = Number(yymmdd.slice(4, 6));

  if (mm < 1 || mm > 12 || dd < 1 || dd > 31) {
    throw createMrzError(errorMessage, 400);
  }

  let fullYear;
  if (pivotMode === 'birth') {
    const currentYY = nowDate.getUTCFullYear() % 100;
    fullYear = yy <= currentYY ? 2000 + yy : 1900 + yy;
  } else {
    fullYear = yy <= 79 ? 2000 + yy : 1900 + yy;
  }

  const utcMidnight = new Date(Date.UTC(fullYear, mm - 1, dd, 0, 0, 0, 0));
  if (
    utcMidnight.getUTCFullYear() !== fullYear ||
    utcMidnight.getUTCMonth() !== mm - 1 ||
    utcMidnight.getUTCDate() !== dd
  ) {
    throw createMrzError(errorMessage, 400);
  }

  return { fullYear, month: mm, day: dd, utcMidnight };
}

function extractMrzLines(input) {
  if (!input || typeof input !== 'object') {
    throw createMrzError('MRZ input is required', 400);
  }

  const hasSeparateLines = input.mrzLine1 !== undefined || input.mrzLine2 !== undefined;
  const hasCombined = input.mrz !== undefined;

  if (!hasSeparateLines && !hasCombined) {
    throw createMrzError('mrzLine1 and mrzLine2 (or 2-line mrz) are required', 400);
  }

  let line1;
  let line2;

  if (hasSeparateLines) {
    if (typeof input.mrzLine1 !== 'string' || typeof input.mrzLine2 !== 'string') {
      throw createMrzError('mrzLine1 and mrzLine2 must be strings', 400);
    }
    line1 = input.mrzLine1.trim().toUpperCase();
    line2 = input.mrzLine2.trim().toUpperCase();

    if (hasCombined && input.mrz !== null) {
      if (typeof input.mrz !== 'string') {
        throw createMrzError('mrz must be a string', 400);
      }
      const splitLines = input.mrz.trim().split(/\r?\n/);
      if (
        splitLines.length !== 2 ||
        splitLines[0].trim().toUpperCase() !== line1 ||
        splitLines[1].trim().toUpperCase() !== line2
      ) {
        throw createMrzError('Conflicting MRZ inputs provided', 400);
      }
    }
  } else {
    if (typeof input.mrz !== 'string') {
      throw createMrzError('mrz must be a 2-line string', 400);
    }
    const splitLines = input.mrz.trim().split(/\r?\n/);
    if (splitLines.length !== 2) {
      throw createMrzError('Invalid MRZ format: expected 2 lines of 44 ICAO characters', 400);
    }
    line1 = splitLines[0].trim().toUpperCase();
    line2 = splitLines[1].trim().toUpperCase();
  }

  if (!MRZ_LINE_REGEX.test(line1) || !MRZ_LINE_REGEX.test(line2)) {
    throw createMrzError('Invalid MRZ format: expected 2 lines of 44 ICAO characters', 400);
  }

  return { line1, line2 };
}

function maskPassportNumber(passportNumber) {
  const len = passportNumber.length;
  if (len <= 2) {
    return '*'.repeat(len);
  }
  if (len <= 4) {
    return '*'.repeat(len - 2) + passportNumber.slice(-2);
  }
  return passportNumber.slice(0, 2) + '*'.repeat(len - 4) + passportNumber.slice(-2);
}

/**
 * Pure ICAO 9303 TD3 2-line passport MRZ parser and mathematical/date/hash verifier.
 * Never returns raw MRZ lines or plaintext passportNumber.
 */
export function parseAndValidateTd3Mrz(input, { userName, now = new Date() } = {}) {
  const { line1, line2 } = extractMrzLines(input);

  const documentCode = line1.slice(0, 2);
  if (!/^P[A-Z<]$/.test(documentCode)) {
    throw createMrzError('Only passports are supported in v1', 400);
  }

  const docNumRaw = line2.slice(0, 9);
  const docNumCheck = line2[9];
  const birthDateRaw = line2.slice(13, 19);
  const birthDateCheck = line2[19];
  const expiryDateRaw = line2.slice(21, 27);
  const expiryDateCheck = line2[27];
  const optionalRaw = line2.slice(28, 42);
  const optionalCheck = line2[42];
  const compositeInput = line2.slice(0, 10) + line2.slice(13, 20) + line2.slice(21, 43);
  const compositeCheck = line2[43];

  if (computeMrzCheckDigit(docNumRaw) !== docNumCheck) {
    throw createMrzError('Invalid MRZ check digit', 400);
  }
  if (computeMrzCheckDigit(birthDateRaw) !== birthDateCheck) {
    throw createMrzError('Invalid MRZ check digit', 400);
  }
  if (computeMrzCheckDigit(expiryDateRaw) !== expiryDateCheck) {
    throw createMrzError('Invalid MRZ check digit', 400);
  }

  const isAllFillerOptional = optionalRaw === '<'.repeat(14);
  const expectedOptionalCheck = computeMrzCheckDigit(optionalRaw);
  const isOptionalCheckValid = isAllFillerOptional
    ? optionalCheck === '<' || optionalCheck === expectedOptionalCheck
    : optionalCheck === expectedOptionalCheck;
  if (!isOptionalCheckValid) {
    throw createMrzError('Invalid MRZ check digit', 400);
  }

  if (computeMrzCheckDigit(compositeInput) !== compositeCheck) {
    throw createMrzError('Invalid MRZ check digit', 400);
  }

  const issuingCountry = line1.slice(2, 5).replace(/</g, '').trim();
  if (!/^[A-Z]{1,3}$/.test(issuingCountry)) {
    throw createMrzError('Invalid passport issuing country', 400);
  }

  const nationality = line2.slice(10, 13).replace(/</g, '').trim();
  if (!/^[A-Z]{1,3}$/.test(nationality)) {
    throw createMrzError('Invalid passport nationality', 400);
  }

  const passportNumber = docNumRaw.replace(/</g, '').trim();
  if (!/^[A-Z0-9]{1,9}$/.test(passportNumber)) {
    throw createMrzError('Invalid passport number', 400);
  }

  const sex = line2[20];
  if (!VALID_SEX_CODES.includes(sex)) {
    throw createMrzError('Invalid passport sex code', 400);
  }

  const parsedBirth = parseMrzCalendarDate(
    birthDateRaw,
    'birth',
    now,
    'Invalid passport birth date'
  );
  const todayUtc = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0, 0)
  );
  if (parsedBirth.utcMidnight > todayUtc) {
    throw createMrzError('Invalid passport birth date', 400);
  }

  const parsedExpiry = parseMrzCalendarDate(
    expiryDateRaw,
    'expiry',
    now,
    'Invalid passport expiry date'
  );
  const expiresAt = new Date(
    Date.UTC(parsedExpiry.fullYear, parsedExpiry.month - 1, parsedExpiry.day, 23, 59, 59, 999)
  );
  if (expiresAt <= now) {
    throw createMrzError('Passport has expired', 400);
  }

  const passportHash = crypto
    .createHash('sha256')
    .update(`${issuingCountry}:${passportNumber}`)
    .digest('hex');

  const maskedHint = maskPassportNumber(passportNumber);

  const mrzNameField = line1.slice(5, 44);
  const [rawSurname = '', ...rawGivenParts] = mrzNameField.split('<<');
  const surname = rawSurname.replace(/</g, ' ').trim();
  const givenNames = rawGivenParts.join(' ').replace(/</g, ' ').trim();
  const nameMatched =
    userName !== undefined ? checkMrzNameMatch(userName, mrzNameField) : null;

  return {
    documentCode,
    issuingCountry,
    nationality,
    passportHash,
    maskedHint,
    sex,
    birthDate: parsedBirth.utcMidnight,
    expiresAt,
    surname,
    givenNames,
    mrzNameField,
    nameMatched,
  };
}

export {
  submitPassportMrzPrecheck,
  getCustomerKycSummary,
  reviewCustomerPassportKyc,
  listAdminKycReviews,
  assertCustomerTopUpKycEligible,
  getAgentCustomerKycDetails,
} from './kyc.js';
