import { createApp } from 'vue'
import App from './App.vue'
import { setUnauthorizedHandler } from './api/client'
import { loginLocation } from './lib/next'
import { router } from './router'
import './style.css'

setUnauthorizedHandler(() => {
  const current = router.currentRoute.value
  if (current.meta.public) return
  void router.replace(loginLocation(current.fullPath))
})

createApp(App).use(router).mount('#app')
