<script setup lang="ts">
import { ref } from 'vue'
import { useRouter } from 'vue-router'
import { ArrowRightIcon } from 'tdesign-icons-vue-next'
import { login } from '../lib/api'
import { busy, run } from '../lib/session'
import Brand from '../components/Brand.vue'
import HolidayScene from '../components/HolidayScene.vue'
const taxi = './taxi.svg'
const skyline = './skyline.svg'

const router = useRouter()
const username = ref(''),
  password = ref('')
function submit() {
  void run(async () => {
    try {
      await login(username.value, password.value)
    } finally {
      password.value = ''
    }
    // Release the login action before the dashboard's mounted hook starts its own request.
    void router.replace('/dashboard')
  })
}
</script>
<template>
  <main class="login">
    <div class="login-panel">
      <div class="login-brand">
        <Brand />
        <HolidayScene variant="login">
          <img class="skyline" :src="skyline" alt="" />
          <img class="cab" :src="taxi" alt="" />
        </HolidayScene>
      </div>
      <form @submit.prevent="submit">
        <h1>运营管理后台</h1>
        <label
          >管理员账号<t-input
            v-model="username"
            autocomplete="username"
            size="large"
            placeholder="请输入账号"
        /></label>
        <label
          >密码<t-input
            v-model="password"
            autocomplete="current-password"
            type="password"
            size="large"
            placeholder="请输入密码"
        /></label>
        <t-button block type="submit" size="large" :loading="busy"
          >登录<ArrowRightIcon v-if="!busy" aria-hidden="true"
        /></t-button>
      </form>
    </div>
  </main>
</template>
<style scoped>
.login {
  min-height: 100vh;
  background: var(--canvas);
  display: grid;
  place-items: center;
  padding: 24px;
}
.login-panel {
  display: grid;
  grid-template-columns: 1fr 1.08fr;
  width: min(100%, 880px);
  background: var(--surface);
  border-radius: var(--radius-l);
  overflow: hidden;
  border: 1px solid var(--line);
  box-shadow: var(--shadow);
}
.login-brand {
  position: relative;
  isolation: isolate;
  padding: 48px 10%;
  background: var(--accent-tint);
}
.identity {
  font-size: 27px;
}
.skyline {
  position: absolute;
  bottom: 60px;
  width: 118%;
  right: 0;
  mix-blend-mode: luminosity;
  opacity: 0.55;
  z-index: -1;
}
.cab {
  position: absolute;
  left: 11%;
  bottom: 28px;
  width: 64%;
}
form {
  padding: 60px 12%;
}
h1 {
  margin-bottom: 32px;
}
.login :deep(.t-input) {
  height: 46px;
}
.login .t-button {
  position: relative;
  margin-top: 12px;
  height: 48px;
  border-radius: 999px;
  font-size: 18px;
  font-weight: 700;
}
.login :deep(.t-button__text) {
  position: static;
}
.login .t-icon {
  position: absolute;
  right: 16px;
  font-size: 24px;
}
@media (max-width: 700px) {
  .login {
    padding: 16px;
  }
  .login-panel {
    max-width: 420px;
    grid-template-columns: 100%;
  }
  .login-brand {
    padding: 24px;
    height: 168px;
  }
  .identity {
    font-size: 22px;
  }
  .skyline {
    height: 94px;
    width: 100%;
    bottom: 25px;
    object-fit: cover;
    object-position: bottom;
  }
  .cab {
    width: 128px;
    bottom: 16px;
    left: 24px;
  }
  form {
    padding: 26px 24px 32px;
  }
  h1 {
    margin-bottom: 20px;
  }
}
</style>
