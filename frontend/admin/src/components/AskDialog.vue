<script setup lang="ts">
// Renders the request from confirm.ts: a question, an optional required reason and, for
// hard-to-undo actions, a field where 确认 must be typed.
import { nextTick, ref, watch } from 'vue'
import { asking, settle } from '../lib/confirm'

const dialog = ref<HTMLDialogElement>()
const text = ref('')
const typed = ref('')
const error = ref('')
watch(asking, async (next) => {
  text.value = ''
  typed.value = ''
  error.value = ''
  await nextTick()
  if (next && !dialog.value?.open) dialog.value?.showModal()
  if (!next && dialog.value?.open) dialog.value.close()
})
function submit() {
  const current = asking.value
  if (!current) return
  const value = text.value.trim()
  if (current.input && !value) return void (error.value = '请填写' + current.input.label)
  if (current.typed && typed.value.trim() !== '确认') return void (error.value = '请输入「确认」两个字')
  settle(current.input ? value : '')
}
// Esc, 关闭 and 取消 all cancel. A close event that arrives after the next question opened is ignored.
function closed() {
  if (!dialog.value?.open) settle(undefined)
}
</script>
<template>
  <dialog ref="dialog" class="ask" @close="closed">
    <template v-if="asking">
      <header>
        <h2>{{ asking.title }}</h2>
        <button type="button" @click="settle(undefined)">关闭</button>
      </header>
      <form novalidate @submit.prevent="submit">
        <p v-if="asking.message">{{ asking.message }}</p>
        <label v-if="asking.input"
          >{{ asking.input.label
          }}<textarea
            v-model="text"
            autofocus
            :maxlength="asking.input.maxlength || 100"
            :placeholder="asking.input.placeholder"
            :aria-invalid="!!error && !text.trim()"
            @input="error = ''"
          />
        </label>
        <label v-if="asking.typed"
          >此操作不易撤销，请输入「确认」两个字继续<input
            v-model="typed"
            :autofocus="!asking.input"
            autocomplete="off"
            :aria-invalid="!!error && typed.trim() !== '确认'"
            @input="error = ''"
        /></label>
        <p v-if="error" class="ask-error" role="alert">{{ error }}</p>
        <div class="ask-actions">
          <t-button type="button" variant="outline" @click="settle(undefined)">取消</t-button>
          <t-button type="submit" :theme="asking.danger ? 'danger' : 'primary'">{{
            asking.confirmText || '确定'
          }}</t-button>
        </div>
      </form>
    </template>
  </dialog>
</template>
<style scoped>
.ask p {
  white-space: pre-line;
}
.ask .ask-error {
  margin: -8px 0 16px;
}
.ask [aria-invalid='true'] {
  border-color: var(--danger);
}
.ask-actions {
  display: flex;
  justify-content: flex-end;
  gap: 12px;
}
</style>
