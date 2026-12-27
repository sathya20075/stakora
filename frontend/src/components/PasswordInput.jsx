import { useState } from 'react';

// A password field with an eye button that shows or hides what was typed.
// Takes the same props as <input>; use it for every password field.
export default function PasswordInput(props) {
  const [shown, setShown] = useState(false);
  const label = shown ? 'Hide password' : 'Show password';
  return (
    <span className="password-input">
      <input autoCapitalize="none" autoCorrect="off" spellCheck={false} {...props} type={shown ? 'text' : 'password'} />
      <button
        type="button"
        className="icon-btn"
        aria-label={label}
        title={label}
        onMouseDown={(e) => e.preventDefault()} // keep the cursor in the field
        onClick={() => setShown(!shown)}
      >
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" />
          <circle cx="12" cy="12" r="3" />
          {shown && <path d="M4 4l16 16" />}
        </svg>
      </button>
    </span>
  );
}
