// quiz 核心的「宿主桥」：把保存 / 重绘 / 分页窗口 / 模考与跳转缓存重置等核心能力，
// 以运行时注入的方式暴露给后续拆出的子 store（exam / jump / backup …）。
//
// 为什么单独成模块：`quiz.js → 子 store` 是静态 import 方向，若子 store 再 `import { useQuizStore }`
// 就会形成「核心 ↔ 子 store」静态循环依赖。沿用仓库既有惯例（progress 的 `setAfterSaveHook`、
// cloud 的 `setCloudHooks`）：核心在实例化时把自己的一组能力闭包注入进来，子 store 只认这个闭包、
// 不认识 quiz store，从而把依赖方向始终保持在「子 store → 宿主闭包」这一侧。
//
// 注意：宿主是「当前 quiz store 实例」的能力快照。Pinia store 实例在 `$reset` 后仍是同一对象，
// 因此闭包里 `this` 始终有效；测试里跨用例请配合 `resetQuizHost()` 复位，避免拿到上一个实例的闭包。

let quizHost = null;

// 由 quiz.js 在 ensureQuizHost() 中调用，注入核心能力闭包。
export function setQuizHost(host) { quizHost = host || null; }

// 子 store 读取宿主；未注入时返回 null，调用方需自行兜底或触发 ensureQuizHost。
export function getQuizHost() { return quizHost; }

// 测试复位：清空宿主，防止跨用例泄漏到上一个 store 实例的闭包。
export function resetQuizHost() { quizHost = null; }
