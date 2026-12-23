<script setup lang="ts">
import { reactive, ref } from 'vue'
import { MessagePlugin } from 'tdesign-vue-next'
import { api, mustChangePassword } from '../lib/api'
import { busy, run, signOut } from '../lib/session'

// Changing the password ends every session of the account, including this one.
const dialog = ref<HTMLDialogElement>()
const required = ref(false)
const form = reactive({ current: '', password: '', repeat: '' })
function open(force: boolean) {
  required.value = force
  Object.assign(form, { current: '', password: '', repeat: '' })
  if (!dialog.value?.open) dialog.value?.showModal()
}
function save() {
  if (form.password !== form.repeat) return void MessagePlugin.error('两次输入的新密码不一致')
  void run(async () => {
    await api('changePassword', { current: form.current, password: form.password })
    mustChangePassword.value = false
    dialog.value?.close()
    void MessagePlugin.success('密码已修改，请重新登录')
    signOut()
  })
}
defineExpose({ open })
</script>
<template>
  <!-- Browsers close a dialog on a second Esc even when the first was refused. -->
  <dialog
    ref="dialog"
    @cancel="required && $event.preventDefault()"
    @close="required && mustChangePassword && dialog?.showModal()"
  >
    <header>
      <h2>{{ required ? '请先设置新密码' : '修改密码' }}</h2>
      <button v-if="!required" @click="dialog?.close()">关闭</button>
      <button v-else @click="signOut">退出登录</button>
    </header>
    <form @submit.prevent="save">
      <p v-if="required">该账号的密码由管理员设置，请改为只有您知道的密码。</p>
      <label
        >当前密码<input v-model="form.current" type="password" required autocomplete="current-password"
      /></label>
      <label
        >新密码<input
          v-model="form.password"
          type="password"
          required
          minlength="10"
          maxlength="72"
          autocomplete="new-password"
      /></label>
      <label
        >再次输入新密码<input v-model="form.repeat" type="password" required autocomplete="new-password"
      /></label>
      <p>至少 10 位，须同时包含字母和数字。修改后需要重新登录。</p>
      <t-button type="submit" :loading="busy" block>保存新密码</t-button>
    </form>
  </dialog>
</template>
