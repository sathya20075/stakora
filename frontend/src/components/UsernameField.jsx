// Mirrors the server rule: 3-30 chars, starts with a letter, then a-z, 0-9 or _.
export const USERNAME_PATTERN = '[A-Za-z][A-Za-z0-9_]{2,29}';

export default function UsernameField({ value, onChange }) {
  return (
    <label>
      Username
      <input
        required
        autoComplete="username"
        autoCapitalize="none"
        spellCheck={false}
        minLength={3}
        maxLength={30}
        pattern={USERNAME_PATTERN}
        title="3-30 characters: start with a letter, then letters, numbers or underscore"
        value={value}
        onChange={(e) => onChange(e.target.value.toLowerCase().replace(/\s/g, ''))}
      />
      <span className="hint">You can sign in with this username or your email. It can't be changed later.</span>
    </label>
  );
}
