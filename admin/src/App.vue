<script setup lang="ts">
import { computed } from 'vue'
import { useRoute } from 'vue-router'
import { sections } from './columns'
import { busy, pending, signOut } from './session'
const route = useRoute()
const shell = computed(() => !route.meta.public)
</script>
<template>
  <div v-if="shell" class="layout">
    <aside>
      <div class="identity"><img src="/logo.png" alt="" /><b>金达莱出行</b></div>
      <router-link v-for="(text, key) in sections" :key="key" :to="'/' + key" active-class="selected">
        {{ text }}<span v-if="key === 'applications' && pending" class="badge">{{ pending }}</span>
      </router-link>
      <button :disabled="busy" @click="signOut">退出登录</button>
    </aside>
    <main class="work"><router-view /></main>
  </div>
  <router-view v-else />
</template>
