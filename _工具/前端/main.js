// 应用入口：安装 Pinia 与路由，加载旧版深色主题与 Element Plus 深色覆盖。
import { createApp } from 'vue';
import { createPinia } from 'pinia';
import App from './App.vue';
import router from './routers/index.js';
import './styles/legacy.css';
import './styles/element-overrides.css';

const app = createApp(App);
app.use(createPinia());
app.use(router);
app.mount('#app');
