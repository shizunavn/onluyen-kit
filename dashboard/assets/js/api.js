/**
 * JSON API client. Same-origin, cookie credentials, structured errors.
 * No document/window access at module top level.
 */

export class ApiError extends Error {
  constructor(code, message, status = 0) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
  }
}

const STATUS_CODE = {
  400: 'BAD_REQUEST',
  401: 'UNAUTHORIZED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  409: 'CONFLICT',
  413: 'PAYLOAD_TOO_LARGE',
  415: 'UNSUPPORTED_MEDIA_TYPE',
  429: 'RATE_LIMITED',
  500: 'INTERNAL',
};

const FALLBACK_MESSAGE = {
  BAD_REQUEST: 'Yêu cầu không hợp lệ.',
  UNAUTHORIZED: 'Chưa xác thực được với bảng điều khiển.',
  FORBIDDEN: 'Yêu cầu bị từ chối.',
  NOT_FOUND: 'Không tìm thấy dữ liệu yêu cầu.',
  CONFLICT: 'Dữ liệu đã thay đổi, vui lòng tải lại.',
  PAYLOAD_TOO_LARGE: 'Dữ liệu gửi lên quá lớn.',
  UNSUPPORTED_MEDIA_TYPE: 'Định dạng dữ liệu không được hỗ trợ.',
  RATE_LIMITED: 'Gửi yêu cầu quá nhanh, vui lòng thử lại.',
  INTERNAL: 'Máy chủ gặp lỗi khi xử lý yêu cầu.',
  NETWORK: 'Không kết nối được máy chủ cục bộ.',
};

export async function apiGet(path) {
  return request('GET', path);
}

export async function apiPost(path, body = {}) {
  return request('POST', path, body);
}

export async function apiPut(path, body = {}) {
  return request('PUT', path, body);
}

export async function apiPatch(path, body = {}) {
  return request('PATCH', path, body);
}

export async function apiDelete(path) {
  return request('DELETE', path);
}

async function request(method, path, body) {
  const headers = { Accept: 'application/json' };
  const init = {
    method,
    credentials: 'same-origin',
    cache: 'no-store',
    headers,
  };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }

  let response;
  try {
    response = await fetch(path, init);
  } catch {
    throw new ApiError('NETWORK', FALLBACK_MESSAGE.NETWORK, 0);
  }

  const text = await response.text();
  let payload = null;
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = null;
    }
  }

  if (!response.ok) {
    const code = payload?.error?.code || STATUS_CODE[response.status] || 'HTTP_ERROR';
    const message =
      payload?.error?.message ||
      FALLBACK_MESSAGE[code] ||
      `Máy chủ trả về lỗi ${response.status}.`;
    throw new ApiError(code, message, response.status);
  }

  return payload ?? { ok: true };
}
