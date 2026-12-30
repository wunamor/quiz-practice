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
    <div class="modal record practice-settings-modal">
      <div class="modal-head">
        <h2 id="recordTitle">备份与同步</h2>
        <button type="button" id="recordClose" data-r="close" title="关闭" aria-label="关闭备份与同步" @click="ui.closeModal('record')">×</button>
      </div>

      <div class="filter-practice practice-modal-body">
        <section class="practice-section">
          <div class="practice-section-title">自动备份</div>
          <div class="practice-group practice-group-sync">
            <div class="sync-top-row">
              <div class="practice-item practice-item-auto-sync">
                <label class="chk">
                  <input type="checkbox" id="cfgAutoSync" :checked="autoSyncOn" @change="quiz.setAutoSync($event.target.checked)">
                  <span>自动备份（本地快照 + 云端同步）</span>
                </label>
              </div>
              <label class="filter-select sync-interval-label">
                <span>间隔</span>
                <select id="cfgSyncEvery" aria-label="自动云备份间隔" :value="syncEveryValue" @change="quiz.setSyncEvery(Number($event.target.value))">
                  <option value="1">1 分钟</option>
                  <option value="5">5 分钟</option>
                  <option value="15">15 分钟</option>
                  <option value="30">30 分钟</option>
                </select>
              </label>
            </div>
            <div id="syncInfo" v-show="!!cloud.syncInfo" class="filter-practice-note sync-info-line" role="status">{{ cloud.syncInfo }}</div>
            <div class="sync-btn-row">
              <button type="button" id="syncNowBtn" class="link-btn" data-sync="now" @click="quiz.syncNowAction()">立即备份</button>
            </div>
          </div>
        </section>

        <section class="practice-section">
          <div class="practice-section-title">云同步</div>
          <div class="record-cloud-row">
            <span class="stat">{{ cloudStatusText }}</span>
            <button
              v-if="quiz.pcCloudEntryVisible"
              type="button"
              id="recordCloudEntry"
              :aria-expanded="cloudExpanded ? 'true' : 'false'"
              aria-controls="cloudFold"
              @click="openCloudFromRecord"
            >{{ cloudExpanded ? '收起' : (cloud.me ? '管理云账号' : '登录 / 注册云同步') }}</button>
            <span v-else id="recordCloudUnavailable" class="stat">{{ quiz.pcCloudNoteText }}</span>
          </div>
          <CloudPanel v-show="cloudExpanded && quiz.pcCloudEntryVisible" embedded />
        </section>

        <section class="practice-section">
          <div class="practice-section-title">本地记录导出 / 导入</div>
          <p class="help-note" style="margin:0">记录默认存在本机浏览器。换设备或清缓存前可复制/下载备份；导入会覆盖当前记录。已登录云同步时备份会记录当前云端用户名，不包含密码。</p>
          <textarea
            id="recordText"
            v-model="text"
            spellcheck="false"
            aria-label="学习记录备份文本"
            placeholder="打开时会自动生成当前记录；也可以粘贴之前保存的备份文本后再点“导入恢复”。"
          ></textarea>
          <p id="recordMsg" class="record-msg" :class="backup.recordMsgCls" role="status">{{ backup.recordMsg }}</p>
          <div class="modal-bar record-bar" style="margin-top:4px">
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
        </section>

        <section class="practice-section">
          <div class="practice-section-title">错题集数据</div>
          <div class="record-wrong-row">
            <button type="button" data-w="export" @click="quiz.wrongAction('export')">⤓ 导出 错题集.txt</button>
            <button type="button" data-w="clear" @click="quiz.wrongAction('clear')">✖ 清空错题记录</button>
            <span class="stat">错题统计会一直保留在本地学习记录里</span>
          </div>
        </section>
      </div>
    </div>
  </div>
</template>

<script setup>
// 统一「备份与同步」模块：收口自动备份、内嵌云同步账号管理、本地记录导出/导入/快照与错题集导出/清空。
import { computed, ref, watch } from 'vue';
import CloudPanel from './CloudPanel.vue';
import { useQuizStore } from '../stores/quiz.js';
import { useBackupStore } from '../stores/backup.js';
import { useUiStore } from '../stores/ui.js';
import { useProgressStore } from '../stores/progress.js';
import { useCloudStore } from '../stores/cloud.js';

const quiz = useQuizStore();
const backup = useBackupStore();
const ui = useUiStore();
const progress = useProgressStore();
const cloud = useCloudStore();

const autoSyncOn = computed(() => !(progress.st.sync && progress.st.sync.auto === false));
const syncEveryValue = computed(() => String((progress.st.sync && progress.st.sync.everyMin) || 5));
const cloudStatusText = computed(() => {
  if (!quiz.pcCloudEntryVisible) return '当前环境未启用云端同步';
  if (cloud.me && cloud.me.username) return `已登录：${cloud.me.username}`;
  return '未登录云同步账号';
});

const text = computed({
  get: () => backup.recordText,
  set: v => backup.setRecordText(v),
});

function act(action) {
  const out = backup.recordAction(action, text.value);
  if (action === 'export' && out) text.value = out;
}
const cloudExpanded = ref(false);
watch(() => ui.modal, m => {
  if (m !== 'record') cloudExpanded.value = false;
});
function openCloudFromRecord() {
  cloudExpanded.value = !cloudExpanded.value;
}
const snapNum = (it, key) => Number(it && it.summary && it.summary[key]) || 0;
const snapBytes = it => Number(it && it.bytes) || 0;
const snapWhen = it => (it && it.at ? new Date(it.at).toLocaleString() : '未知时间');
</script>
