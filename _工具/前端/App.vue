<template>
  <el-config-provider :locale="zhCn">
    <router-view />
  </el-config-provider>
</template>

<script setup>
// 根组件：挂 Element Plus 全局配置（中文语料），页面主体由路由渲染。
// 说明：题卡 / 弹窗沿用 legacy.css 的既有 DOM 结构，Element Plus 只用于通用交互组件，
// 新增组件可直接用 el-* （已配置按需引入与深色覆盖）。
import { ElConfigProvider } from 'element-plus';
import zhCn from 'element-plus/es/locale/lang/zh-cn';
</script>
