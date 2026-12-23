// 路由：沿用 /quiz/ 基址与 ?subject=<key> 查询串；hash 路径只映射模式预设。
import { createRouter, createWebHashHistory } from 'vue-router';
import QuizView from '../views/QuizView.vue';

const routes = [
  { path: '/', name: 'quiz-home', component: QuizView },
  { path: '/:preset(practice|memory|exam|wrong|wrong-book|hot|search)', name: 'quiz-preset', component: QuizView },
  { path: '/:pathMatch(.*)*', name: 'quiz-fallback', component: QuizView },
];

export default createRouter({
  history: createWebHashHistory(),
  routes,
});
