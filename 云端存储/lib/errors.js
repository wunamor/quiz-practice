// 统一业务错误：携带 HTTP 状态码、机器可读错误码和可选附加字段。
// Controller 不手工拼错误响应，全部交给 toErrorResponse 转换。
export class AppError extends Error {
  constructor(status, code, message, extra) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.extra = extra || null;
  }
}

// 400 参数错误
export function badRequest(message, code = 'bad_request') {
  return new AppError(400, code, message);
}

// 401 未登录或会话失效
export function unauthorized(message = '请先登录', code = 'unauthorized') {
  return new AppError(401, code, message);
}

// 403 已登录但无权限
export function forbidden(message = '没有权限执行该操作', code = 'forbidden') {
  return new AppError(403, code, message);
}

// 404 资源不存在
export function notFound(message = '资源不存在', code = 'not_found') {
  return new AppError(404, code, message);
}

// 409 版本冲突；record 为云端当前记录（可能为 null），方便客户端重新选择
export function conflict(message, record) {
  return new AppError(409, 'conflict', message, {record: record === undefined ? null : record});
}

// 413 超出容量配额
export function quotaExceeded(used, quota) {
  return new AppError(413, 'quota_exceeded', '云端存储容量不足', {used, quota});
}

// 把任意异常转成 {status, payload}；未知异常统一 500，不泄露内部细节。
export function toErrorResponse(err) {
  if (err && err.name === 'AppError' && typeof err.status === 'number' && typeof err.code === 'string') {
    const payload = Object.assign({error: err.code, message: err.message}, err.extra || {});
    return {status: err.status, payload};
  }
  return {status: 500, payload: {error: 'internal_error', message: '服务器内部错误'}};
}
