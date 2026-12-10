export class DeskError extends Error {
  constructor(code, message, status = 409, details) {
    super(message);
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export function reject(code, message, status, details) {
  throw new DeskError(code, message, status, details);
}

export function integer(value, name, min, max) {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    reject('invalid_number', name + '应为 ' + min + ' 至 ' + max + ' 的整数', 400);
  }
  return value;
}

export function identifier(value, name) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(value)) {
    reject('invalid_id', name + '格式无效', 400);
  }
  return value;
}

export function revision(value) {
  return integer(value, '办理版本', 1, Number.MAX_SAFE_INTEGER);
}

export function note(value) {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (!trimmed || trimmed.length > 120 || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    reject('invalid_note', '交接凭证应为 1 至 120 个可见字符', 400);
  }
  return trimmed;
}
