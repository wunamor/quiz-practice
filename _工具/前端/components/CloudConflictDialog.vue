<template>
  <div
    id="cloudConflictModal"
    class="modal-mask"
    role="dialog"
    aria-modal="true"
    aria-labelledby="cloudConflictTitle"
    :hidden="!cloud.pendingConflict"
    @click.self="cloud.conflictAction('cancel')"
  >
    <div class="modal">
      <h2 id="cloudConflictTitle">同步冲突</h2>
      <p id="cloudConflictText">{{ cloud.pendingConflictText }}</p>
      <p class="help-note">「云端覆盖本地」会丢弃本机未上传改动；「本地覆盖云端」会覆盖云端记录；「按题合并」保留两边答题进度，界面配置取最近修改的一边后上传。</p>
      <div class="modal-bar cloud-conflict-bar">
        <button type="button" data-cf="cancel" @click="cloud.conflictAction('cancel')">取消</button>
        <button type="button" data-cf="cloud" @click="cloud.conflictAction('cloud')">云端覆盖本地</button>
        <button type="button" data-cf="local" @click="cloud.conflictAction('local')">本地覆盖云端</button>
        <button type="button" class="primary" data-cf="merge" @click="cloud.conflictAction('merge')">按题合并</button>
      </div>
    </div>
  </div>
</template>

<script setup>
// 云同步冲突弹窗：由 cloud.pendingConflict 驱动显示，四选一（取消 / 云端 / 本地 / 合并）。
import { useCloudStore } from '../stores/cloud.js';

const cloud = useCloudStore();
</script>
