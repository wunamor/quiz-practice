<template>
  <span v-if="resolvedVariant === 'inline'" class="md-view md-inline">
    <template v-for="(n, ni) in inlineNodes" :key="ni">
      <code v-if="n.type === 'code'" class="inline-code">{{ n.text }}</code>
      <strong v-else-if="n.type === 'strong'">
        <template v-for="(sn, sni) in n.nodes" :key="sni">
          <code v-if="sn.type === 'code'" class="inline-code">{{ sn.text }}</code>
          <em v-else-if="sn.type === 'em'">
            <template v-for="(en, eni) in sn.nodes" :key="eni">
              <code v-if="en.type === 'code'" class="inline-code">{{ en.text }}</code>
              <img v-else-if="en.type === 'image'" class="md-img" :src="en.src" :alt="en.alt" loading="lazy">
              <template v-else>{{ en.text }}</template>
            </template>
          </em>
          <img v-else-if="sn.type === 'image'" class="md-img" :src="sn.src" :alt="sn.alt" loading="lazy">
          <template v-else>{{ sn.text }}</template>
        </template>
      </strong>
      <em v-else-if="n.type === 'em'">
        <template v-for="(en, eni) in n.nodes" :key="eni">
          <code v-if="en.type === 'code'" class="inline-code">{{ en.text }}</code>
          <strong v-else-if="en.type === 'strong'">
            <template v-for="(sn, sni) in en.nodes" :key="sni">
              <code v-if="sn.type === 'code'" class="inline-code">{{ sn.text }}</code>
              <img v-else-if="sn.type === 'image'" class="md-img" :src="sn.src" :alt="sn.alt" loading="lazy">
              <template v-else>{{ sn.text }}</template>
            </template>
          </strong>
          <img v-else-if="en.type === 'image'" class="md-img" :src="en.src" :alt="en.alt" loading="lazy">
          <template v-else>{{ en.text }}</template>
        </template>
      </em>
      <a v-else-if="n.type === 'link'" class="md-link" :href="n.href" target="_blank" rel="noopener noreferrer">{{ n.text }}</a>
      <img v-else-if="n.type === 'image'" class="md-img" :src="n.src" :alt="n.alt" loading="lazy">
      <template v-else>{{ n.text }}</template>
    </template>
  </span>

  <div v-else class="md-view" :class="'md-' + resolvedVariant">
    <template v-for="(block, bi) in blocks" :key="bi">
      <component
        :is="'h' + block.level"
        v-if="block.type === 'heading'"
        :class="'md-h md-h' + block.level"
      >
        <template v-for="(n, ni) in block.nodes" :key="ni">
          <code v-if="n.type === 'code'" class="inline-code">{{ n.text }}</code>
          <strong v-else-if="n.type === 'strong'">
            <template v-for="(sn, sni) in n.nodes" :key="sni">
              <code v-if="sn.type === 'code'" class="inline-code">{{ sn.text }}</code>
              <em v-else-if="sn.type === 'em'">
                <template v-for="(en, eni) in sn.nodes" :key="eni">
                  <code v-if="en.type === 'code'" class="inline-code">{{ en.text }}</code>
                  <img v-else-if="en.type === 'image'" class="md-img" :src="en.src" :alt="en.alt" loading="lazy">
                  <template v-else>{{ en.text }}</template>
                </template>
              </em>
              <img v-else-if="sn.type === 'image'" class="md-img" :src="sn.src" :alt="sn.alt" loading="lazy">
              <template v-else>{{ sn.text }}</template>
            </template>
          </strong>
          <em v-else-if="n.type === 'em'">
            <template v-for="(en, eni) in n.nodes" :key="eni">
              <code v-if="en.type === 'code'" class="inline-code">{{ en.text }}</code>
              <strong v-else-if="en.type === 'strong'">
                <template v-for="(sn, sni) in en.nodes" :key="sni">
                  <code v-if="sn.type === 'code'" class="inline-code">{{ sn.text }}</code>
                  <img v-else-if="sn.type === 'image'" class="md-img" :src="sn.src" :alt="sn.alt" loading="lazy">
                  <template v-else>{{ sn.text }}</template>
                </template>
              </strong>
              <img v-else-if="en.type === 'image'" class="md-img" :src="en.src" :alt="en.alt" loading="lazy">
              <template v-else>{{ en.text }}</template>
            </template>
          </em>
          <a v-else-if="n.type === 'link'" class="md-link" :href="n.href" target="_blank" rel="noopener noreferrer">{{ n.text }}</a>
          <img v-else-if="n.type === 'image'" class="md-img" :src="n.src" :alt="n.alt" loading="lazy">
          <template v-else>{{ n.text }}</template>
        </template>
      </component>

      <pre
        v-else-if="block.type === 'code'"
        class="code-block md-code-block"
        :data-lang="block.lang || null"
      ><code><template v-if="block.tokens"><template v-for="(t, ti) in block.tokens" :key="ti"><span v-if="t.kind" :class="'tok-' + t.kind">{{ t.text }}</span><template v-else>{{ t.text }}</template></template></template><template v-else>{{ block.raw }}</template></code></pre>

      <hr v-else-if="block.type === 'hr'" class="md-hr">

      <blockquote v-else-if="block.type === 'blockquote'" class="md-quote">
        <template v-for="(lineNodes, li) in block.lines" :key="li">
          <br v-if="li > 0">
          <template v-for="(n, ni) in lineNodes" :key="ni">
            <code v-if="n.type === 'code'" class="inline-code">{{ n.text }}</code>
            <strong v-else-if="n.type === 'strong'">
              <template v-for="(sn, sni) in n.nodes" :key="sni">
                <code v-if="sn.type === 'code'" class="inline-code">{{ sn.text }}</code>
                <em v-else-if="sn.type === 'em'">
                  <template v-for="(en, eni) in sn.nodes" :key="eni">
                    <code v-if="en.type === 'code'" class="inline-code">{{ en.text }}</code>
                    <img v-else-if="en.type === 'image'" class="md-img" :src="en.src" :alt="en.alt" loading="lazy">
                    <template v-else>{{ en.text }}</template>
                  </template>
                </em>
                <img v-else-if="sn.type === 'image'" class="md-img" :src="sn.src" :alt="sn.alt" loading="lazy">
                <template v-else>{{ sn.text }}</template>
              </template>
            </strong>
            <em v-else-if="n.type === 'em'">
              <template v-for="(en, eni) in n.nodes" :key="eni">
                <code v-if="en.type === 'code'" class="inline-code">{{ en.text }}</code>
                <strong v-else-if="en.type === 'strong'">
                  <template v-for="(sn, sni) in en.nodes" :key="sni">
                    <code v-if="sn.type === 'code'" class="inline-code">{{ sn.text }}</code>
                    <img v-else-if="sn.type === 'image'" class="md-img" :src="sn.src" :alt="sn.alt" loading="lazy">
                    <template v-else>{{ sn.text }}</template>
                  </template>
                </strong>
                <img v-else-if="en.type === 'image'" class="md-img" :src="en.src" :alt="en.alt" loading="lazy">
                <template v-else>{{ en.text }}</template>
              </template>
            </em>
            <a v-else-if="n.type === 'link'" class="md-link" :href="n.href" target="_blank" rel="noopener noreferrer">{{ n.text }}</a>
            <img v-else-if="n.type === 'image'" class="md-img" :src="n.src" :alt="n.alt" loading="lazy">
            <template v-else>{{ n.text }}</template>
          </template>
        </template>
      </blockquote>

      <ul v-else-if="block.type === 'ul'" class="md-list md-ul">
        <li v-for="(item, ii) in block.items" :key="ii">
          <template v-for="(n, ni) in itemNodesOf(item)" :key="ni">
            <code v-if="n.type === 'code'" class="inline-code">{{ n.text }}</code>
            <strong v-else-if="n.type === 'strong'">
              <template v-for="(sn, sni) in n.nodes" :key="sni">
                <code v-if="sn.type === 'code'" class="inline-code">{{ sn.text }}</code>
                <em v-else-if="sn.type === 'em'">
                  <template v-for="(en, eni) in sn.nodes" :key="eni">
                    <code v-if="en.type === 'code'" class="inline-code">{{ en.text }}</code>
                    <img v-else-if="en.type === 'image'" class="md-img" :src="en.src" :alt="en.alt" loading="lazy">
                    <template v-else>{{ en.text }}</template>
                  </template>
                </em>
                <img v-else-if="sn.type === 'image'" class="md-img" :src="sn.src" :alt="sn.alt" loading="lazy">
                <template v-else>{{ sn.text }}</template>
              </template>
            </strong>
            <em v-else-if="n.type === 'em'">
              <template v-for="(en, eni) in n.nodes" :key="eni">
                <code v-if="en.type === 'code'" class="inline-code">{{ en.text }}</code>
                <strong v-else-if="en.type === 'strong'">
                  <template v-for="(sn, sni) in en.nodes" :key="sni">
                    <code v-if="sn.type === 'code'" class="inline-code">{{ sn.text }}</code>
                    <img v-else-if="sn.type === 'image'" class="md-img" :src="sn.src" :alt="sn.alt" loading="lazy">
                    <template v-else>{{ sn.text }}</template>
                  </template>
                </strong>
                <img v-else-if="en.type === 'image'" class="md-img" :src="en.src" :alt="en.alt" loading="lazy">
                <template v-else>{{ en.text }}</template>
              </template>
            </em>
            <a v-else-if="n.type === 'link'" class="md-link" :href="n.href" target="_blank" rel="noopener noreferrer">{{ n.text }}</a>
            <img v-else-if="n.type === 'image'" class="md-img" :src="n.src" :alt="n.alt" loading="lazy">
            <template v-else>{{ n.text }}</template>
          </template>
          <MarkdownView
            v-if="itemChildrenOf(item).length"
            :blocks="itemChildrenOf(item)"
            variant="nested"
          />
        </li>
      </ul>

      <ol
        v-else-if="block.type === 'ol'"
        class="md-list md-ol"
        :start="block.start != null && block.start !== 1 ? block.start : null"
      >
        <li v-for="(item, ii) in block.items" :key="ii">
          <template v-for="(n, ni) in itemNodesOf(item)" :key="ni">
            <code v-if="n.type === 'code'" class="inline-code">{{ n.text }}</code>
            <strong v-else-if="n.type === 'strong'">
              <template v-for="(sn, sni) in n.nodes" :key="sni">
                <code v-if="sn.type === 'code'" class="inline-code">{{ sn.text }}</code>
                <em v-else-if="sn.type === 'em'">
                  <template v-for="(en, eni) in sn.nodes" :key="eni">
                    <code v-if="en.type === 'code'" class="inline-code">{{ en.text }}</code>
                    <img v-else-if="en.type === 'image'" class="md-img" :src="en.src" :alt="en.alt" loading="lazy">
                    <template v-else>{{ en.text }}</template>
                  </template>
                </em>
                <img v-else-if="sn.type === 'image'" class="md-img" :src="sn.src" :alt="sn.alt" loading="lazy">
                <template v-else>{{ sn.text }}</template>
              </template>
            </strong>
            <em v-else-if="n.type === 'em'">
              <template v-for="(en, eni) in n.nodes" :key="eni">
                <code v-if="en.type === 'code'" class="inline-code">{{ en.text }}</code>
                <strong v-else-if="en.type === 'strong'">
                  <template v-for="(sn, sni) in en.nodes" :key="sni">
                    <code v-if="sn.type === 'code'" class="inline-code">{{ sn.text }}</code>
                    <img v-else-if="sn.type === 'image'" class="md-img" :src="sn.src" :alt="sn.alt" loading="lazy">
                    <template v-else>{{ sn.text }}</template>
                  </template>
                </strong>
                <img v-else-if="en.type === 'image'" class="md-img" :src="en.src" :alt="en.alt" loading="lazy">
                <template v-else>{{ en.text }}</template>
              </template>
            </em>
            <a v-else-if="n.type === 'link'" class="md-link" :href="n.href" target="_blank" rel="noopener noreferrer">{{ n.text }}</a>
            <img v-else-if="n.type === 'image'" class="md-img" :src="n.src" :alt="n.alt" loading="lazy">
            <template v-else>{{ n.text }}</template>
          </template>
          <MarkdownView
            v-if="itemChildrenOf(item).length"
            :blocks="itemChildrenOf(item)"
            variant="nested"
          />
        </li>
      </ol>

      <div v-else-if="block.type === 'table'" class="md-table-wrap">
        <table class="md-table">
          <thead>
            <tr>
              <th v-for="(cellNodes, hi) in block.headers" :key="hi">
                <template v-for="(n, ni) in cellNodes" :key="ni">
                  <code v-if="n.type === 'code'" class="inline-code">{{ n.text }}</code>
                  <strong v-else-if="n.type === 'strong'">
                    <template v-for="(sn, sni) in n.nodes" :key="sni">
                      <code v-if="sn.type === 'code'" class="inline-code">{{ sn.text }}</code>
                      <em v-else-if="sn.type === 'em'">
                        <template v-for="(en, eni) in sn.nodes" :key="eni">
                          <code v-if="en.type === 'code'" class="inline-code">{{ en.text }}</code>
                          <img v-else-if="en.type === 'image'" class="md-img" :src="en.src" :alt="en.alt" loading="lazy">
                          <template v-else>{{ en.text }}</template>
                        </template>
                      </em>
                      <img v-else-if="sn.type === 'image'" class="md-img" :src="sn.src" :alt="sn.alt" loading="lazy">
                      <template v-else>{{ sn.text }}</template>
                    </template>
                  </strong>
                  <em v-else-if="n.type === 'em'">
                    <template v-for="(en, eni) in n.nodes" :key="eni">
                      <code v-if="en.type === 'code'" class="inline-code">{{ en.text }}</code>
                      <strong v-else-if="en.type === 'strong'">
                        <template v-for="(sn, sni) in en.nodes" :key="sni">
                          <code v-if="sn.type === 'code'" class="inline-code">{{ sn.text }}</code>
                          <img v-else-if="sn.type === 'image'" class="md-img" :src="sn.src" :alt="sn.alt" loading="lazy">
                          <template v-else>{{ sn.text }}</template>
                        </template>
                      </strong>
                      <img v-else-if="en.type === 'image'" class="md-img" :src="en.src" :alt="en.alt" loading="lazy">
                      <template v-else>{{ en.text }}</template>
                    </template>
                  </em>
                  <a v-else-if="n.type === 'link'" class="md-link" :href="n.href" target="_blank" rel="noopener noreferrer">{{ n.text }}</a>
                  <img v-else-if="n.type === 'image'" class="md-img" :src="n.src" :alt="n.alt" loading="lazy">
                  <template v-else>{{ n.text }}</template>
                </template>
              </th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(row, ri) in block.rows" :key="ri">
              <td v-for="(cellNodes, ci) in row" :key="ci">
                <template v-for="(n, ni) in cellNodes" :key="ni">
                  <code v-if="n.type === 'code'" class="inline-code">{{ n.text }}</code>
                  <strong v-else-if="n.type === 'strong'">
                    <template v-for="(sn, sni) in n.nodes" :key="sni">
                      <code v-if="sn.type === 'code'" class="inline-code">{{ sn.text }}</code>
                      <em v-else-if="sn.type === 'em'">
                        <template v-for="(en, eni) in sn.nodes" :key="eni">
                          <code v-if="en.type === 'code'" class="inline-code">{{ en.text }}</code>
                          <img v-else-if="en.type === 'image'" class="md-img" :src="en.src" :alt="en.alt" loading="lazy">
                          <template v-else>{{ en.text }}</template>
                        </template>
                      </em>
                      <img v-else-if="sn.type === 'image'" class="md-img" :src="sn.src" :alt="sn.alt" loading="lazy">
                      <template v-else>{{ sn.text }}</template>
                    </template>
                  </strong>
                  <em v-else-if="n.type === 'em'">
                    <template v-for="(en, eni) in n.nodes" :key="eni">
                      <code v-if="en.type === 'code'" class="inline-code">{{ en.text }}</code>
                      <strong v-else-if="en.type === 'strong'">
                        <template v-for="(sn, sni) in en.nodes" :key="sni">
                          <code v-if="sn.type === 'code'" class="inline-code">{{ sn.text }}</code>
                          <img v-else-if="sn.type === 'image'" class="md-img" :src="sn.src" :alt="sn.alt" loading="lazy">
                          <template v-else>{{ sn.text }}</template>
                        </template>
                      </strong>
                      <img v-else-if="en.type === 'image'" class="md-img" :src="en.src" :alt="en.alt" loading="lazy">
                      <template v-else>{{ en.text }}</template>
                    </template>
                  </em>
                  <a v-else-if="n.type === 'link'" class="md-link" :href="n.href" target="_blank" rel="noopener noreferrer">{{ n.text }}</a>
                  <img v-else-if="n.type === 'image'" class="md-img" :src="n.src" :alt="n.alt" loading="lazy">
                  <template v-else>{{ n.text }}</template>
                </template>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <p v-else class="md-p">
        <template v-for="(lineNodes, li) in block.lines" :key="li">
          <br v-if="li > 0">
          <template v-for="(n, ni) in lineNodes" :key="ni">
            <code v-if="n.type === 'code'" class="inline-code">{{ n.text }}</code>
            <strong v-else-if="n.type === 'strong'">
              <template v-for="(sn, sni) in n.nodes" :key="sni">
                <code v-if="sn.type === 'code'" class="inline-code">{{ sn.text }}</code>
                <em v-else-if="sn.type === 'em'">
                  <template v-for="(en, eni) in sn.nodes" :key="eni">
                    <code v-if="en.type === 'code'" class="inline-code">{{ en.text }}</code>
                    <img v-else-if="en.type === 'image'" class="md-img" :src="en.src" :alt="en.alt" loading="lazy">
                    <template v-else>{{ en.text }}</template>
                  </template>
                </em>
                <img v-else-if="sn.type === 'image'" class="md-img" :src="sn.src" :alt="sn.alt" loading="lazy">
                <template v-else>{{ sn.text }}</template>
              </template>
            </strong>
            <em v-else-if="n.type === 'em'">
              <template v-for="(en, eni) in n.nodes" :key="eni">
                <code v-if="en.type === 'code'" class="inline-code">{{ en.text }}</code>
                <strong v-else-if="en.type === 'strong'">
                  <template v-for="(sn, sni) in en.nodes" :key="sni">
                    <code v-if="sn.type === 'code'" class="inline-code">{{ sn.text }}</code>
                    <img v-else-if="sn.type === 'image'" class="md-img" :src="sn.src" :alt="sn.alt" loading="lazy">
                    <template v-else>{{ sn.text }}</template>
                  </template>
                </strong>
                <img v-else-if="en.type === 'image'" class="md-img" :src="en.src" :alt="en.alt" loading="lazy">
                <template v-else>{{ en.text }}</template>
              </template>
            </em>
            <a v-else-if="n.type === 'link'" class="md-link" :href="n.href" target="_blank" rel="noopener noreferrer">{{ n.text }}</a>
            <img v-else-if="n.type === 'image'" class="md-img" :src="n.src" :alt="n.alt" loading="lazy">
            <template v-else>{{ n.text }}</template>
          </template>
        </template>
      </p>
    </template>
  </div>
</template>

<script setup>
/**
 * 公共只读 Markdown 阅览组件（纯 Vue 模板渲染 AST，零业务依赖、无原生 HTML 注入）。
 * 支持三种排版变体：
 * - variant="chat"：AI 对话弹窗宽松阅读排版（15px/1.75，移动端 14.5px）
 * - variant="compact"：题干、参考答案与解析区紧凑排版（兼容 compact 布尔 prop）
 * - variant="inline"：选项内联排版（不额外撑高行距）
 */
import { computed } from 'vue';
import { parseMarkdownBlocks, parseMarkdownInline } from '../utils/markdownAst.js';

const props = defineProps({
  /** 原始 Markdown 文本内容。 */
  content: { type: String, default: '' },
  /** 可选预解析块级 AST（供列表项内嵌套子块递归渲染使用，避免二次解析）。 */
  blocks: { type: Array, default: null },
  /** 排版变体：chat / compact / inline / nested。 */
  variant: { type: String, default: '' },
  /** 兼容旧布尔 prop：compact=true 等价于 variant="compact"。 */
  compact: { type: Boolean, default: false },
});

const resolvedVariant = computed(() => {
  if (props.variant === 'chat' || props.variant === 'compact' || props.variant === 'inline' || props.variant === 'nested') {
    return props.variant;
  }
  return props.compact ? 'compact' : 'chat';
});

const blocks = computed(() => {
  if (resolvedVariant.value === 'inline') return [];
  if (Array.isArray(props.blocks)) return props.blocks;
  return parseMarkdownBlocks(props.content);
});
const inlineNodes = computed(() => (
  resolvedVariant.value === 'inline' ? parseMarkdownInline(props.content) : []
));

function itemNodesOf(item) {
  if (Array.isArray(item)) return item;
  return (item && Array.isArray(item.nodes)) ? item.nodes : [];
}

function itemChildrenOf(item) {
  return (item && !Array.isArray(item) && Array.isArray(item.children)) ? item.children : [];
}
</script>
