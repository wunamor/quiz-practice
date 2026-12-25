<template>
  <div
    id="recordModal"
    class="modal-mask"
    role="dialog"
    aria-modal="true"
    aria-labelledby="recordTitle"
    :hidden="ui.modal !== 'record'"
    @click.self="ui.closeModal('record')"
  >
    <div class="modal record">
      <div class="modal-head">
        <h2 id="recordTitle">学习记录备份</h2>
        <button type="button" id="recordClose" data-r="close" title="关闭" aria-label="关闭学习记录备份" @click="ui.closeModal('record')">×</button>
      </div>
      <p class="help-note">记录默认存在本机浏览器。换手机、换浏览器或清缓存前可复制/下载备份；导入会覆盖当前记录。已登录云同步时备份会记录当前云端用户名，不包含密码。</p>
      <textarea
        id="recordText"
        v-model="text"
        spellcheck="false"
        aria-label="学习记录备份文本"
        placeholder="打开时会自动生成当前记录；也可以粘贴之前保存的备份文本后再点“导入恢复”。"
      ></textarea>
      <p id="recordMsg" class="record-msg" :class="backup.recordMsgCls" role="status">{{ backup.recordMsg }}</p>
      <div class="modal-bar record-bar">
        <button type="button" id="recordExport" data-r="export" @click="act('export')">生成备份</button>
        <button type="button" id="recordCopy" data-r="copy" @click="act('copy')">复制</button>
        <button type="button" id="recordDownload" data-r="download" @click="act('download')">下载 .json</button>
        <button type="button" id="recordImport" class="primary" data-r="import" @click="act('import')">导入恢复</button>
      </div>
      <div class="record-snaps-head"><span class="stat">本机自动快照（最近 10 份，按内容去重）</span></div>
      <div id="recordSnaps" class="record-snaps" role="list">
        <div v-if="!backup.recordSnaps.length" class="stat">暂无本地快照（每次保存学习记录时自动生成，最多保留 10 份，内容相同自动去重）</div>
        <div v-for="it in backup.recordSnaps" v-else :key="it.slot" class="snap-item" role="listitem">
          <span>{{ snapWhen(it) }} · 已做 {{ snapNum(it, 'done') }} / 正确 {{ snapNum(it, 'right') }} / 错题 {{ snapNum(it, 'wrong') }} · {{ snapBytes(it) }} B</span>
          <button type="button" class="link-btn" :data-snap="it.slot" @click="backup.restoreSnapshot(it.slot)">恢复此快照</button>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
// 学习记录备份弹窗：导出 / 复制 / 下载 / 导入 + 本地滚动快照一键恢复。
// 备份文本、状态提示与快照数据直连 backup store，关闭/导入关窗经 ui store，避免经 quiz 核心门面转发。
import { computed } from 'vue';
import { useBackupStore } from '../stores/backup.js';
import { useUiStore } from '../stores/ui.js';

const backup = useBackupStore();
const ui = useUiStore();
const text = computed({
  get: () => backup.recordText,
  set: v => backup.setRecordText(v),
});

function act(action) {
  const out = backup.recordAction(action, text.value);
  if (action === 'export' && out) text.value = out;
}
const snapNum = (it, key) => Number(it && it.summary && it.summary[key]) || 0;
const snapBytes = it => Number(it && it.bytes) || 0;
const snapWhen = it => (it && it.at ? new Date(it.at).toLocaleString() : '未知时间');
</script>
