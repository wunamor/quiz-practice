// 字节数与时间格式化小工具。
export function fmtBytes(n) {
  n = Number(n) || 0;
  if (n < 1024) return n + ' B';
  if (n < 1048576) return (n / 1024).toFixed(1).replace(/\.0$/, '') + ' KB';
  return (n / 1048576).toFixed(2).replace(/\.?0+$/, '') + ' MB';
}
