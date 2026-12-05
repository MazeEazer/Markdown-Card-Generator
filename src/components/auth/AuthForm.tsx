import { useState } from 'react'
import { useAuth } from '../../contexts/AuthContext'

export function AuthForm({ mode, onSwitch }: { mode: 'login' | 'signup'; onSwitch: () => void }) {
  const signup = mode === 'signup'
  const { signIn, signUp } = useAuth()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [fullName, setFullName] = useState('')
  const [error, setError] = useState('')
  const [success, setSuccess] = useState(false)
  const [loading, setLoading] = useState(false)

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault()
    setError('')
    setLoading(true)
    const result = signup ? await signUp(email, password, fullName) : await signIn(email, password)
    if (result.error) setError(result.error.message)
    else if (signup) setSuccess(true)
    setLoading(false)
  }

  if (success) return (
    <div className="text-center space-y-3">
      <h2 className="text-xl font-semibold tracking-tight">Проверьте почту</h2>
      <p className="text-ink-muted">Мы отправили ссылку для подтверждения на <strong>{email}</strong></p>
    </div>
  )

  const passwordLabel = signup ? 'Пароль (мин. 6 символов)' : 'Пароль'
  return (
    <form onSubmit={handleSubmit} className="space-y-3">
      {error && <div className="p-3 rounded-md bg-red-50 text-red-700 text-sm border border-red-200" role="alert">{error}</div>}
      {signup && <input type="text" placeholder="Имя" aria-label="Имя" value={fullName}
        onChange={(event) => setFullName(event.target.value)} required className="ui-field" />}
      <input type="email" placeholder="Email" aria-label="Email" value={email}
        onChange={(event) => setEmail(event.target.value)} required className="ui-field" />
      <input type="password" placeholder={passwordLabel} aria-label={passwordLabel} value={password}
        onChange={(event) => setPassword(event.target.value)} minLength={signup ? 6 : undefined} required className="ui-field" />
      <button type="submit" disabled={loading} className="ui-btn-primary w-full">
        {signup ? (loading ? 'Регистрируемся...' : 'Зарегистрироваться') : (loading ? 'Входим...' : 'Войти')}
      </button>
      <p className="text-center text-sm text-ink-muted">
        {signup ? 'Уже есть аккаунт?' : 'Нет аккаунта?'}{' '}
        <button type="button" onClick={onSwitch} className="font-medium text-ink underline underline-offset-4">
          {signup ? 'Войти' : 'Зарегистрироваться'}
        </button>
      </p>
    </form>
  )
}
