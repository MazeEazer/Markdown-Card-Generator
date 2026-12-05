// Запоминаем выбранную до входа форму в пределах вкладки.

export type StartIntent = 'ai' | 'template'

const KEY = 'mdcard:start-intent'

export function saveStartIntent(intent: StartIntent) {
  try {
    sessionStorage.setItem(KEY, intent)
  } catch {
    // хранилище недоступно — после входа пользователь нажмёт кнопку ещё раз
  }
}

/** Прочитать и забыть: форма открывается один раз, а не при каждом возврате к списку. */
export function takeStartIntent(): StartIntent | null {
  try {
    const value = sessionStorage.getItem(KEY)
    sessionStorage.removeItem(KEY)
    return value === 'ai' || value === 'template' ? value : null
  } catch {
    return null
  }
}
