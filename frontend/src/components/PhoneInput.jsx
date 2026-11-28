// Phone number with a country code. Value is E.164, e.g. "+919876543210".
export const DIAL_CODES = [
  { code: '+91', label: 'India +91' },
  { code: '+1', label: 'USA / Canada +1' },
  { code: '+44', label: 'UK +44' },
  { code: '+971', label: 'UAE +971' },
  { code: '+65', label: 'Singapore +65' },
  { code: '+60', label: 'Malaysia +60' },
  { code: '+92', label: 'Pakistan +92' },
  { code: '+880', label: 'Bangladesh +880' },
  { code: '+94', label: 'Sri Lanka +94' },
  { code: '+977', label: 'Nepal +977' },
];

// Split "+919876543210" into ["+91", "9876543210"] using the longest known code.
export function splitPhone(value) {
  if (!value) return ['+91', ''];
  const match = [...DIAL_CODES].sort((a, b) => b.code.length - a.code.length).find((d) => value.startsWith(d.code));
  return match ? [match.code, value.slice(match.code.length)] : ['+91', value.replace(/^\+/, '')];
}

export default function PhoneInput({ value, onChange, required = false, label = 'Phone number' }) {
  const [code, number] = splitPhone(value);
  const set = (c, n) => onChange(n ? `${c}${n}` : '');
  return (
    <label>
      {label}
      <div className="row">
        <select className="dial" value={code} onChange={(e) => set(e.target.value, number)} aria-label="Country code">
          {DIAL_CODES.map((d) => (
            <option key={d.code} value={d.code}>{d.label}</option>
          ))}
        </select>
        <input
          type="tel"
          inputMode="numeric"
          autoComplete="tel-national"
          required={required}
          minLength={6}
          maxLength={14}
          placeholder={code === '+91' ? '9876543210' : 'Phone number'}
          value={number}
          onChange={(e) => set(code, e.target.value.replace(/\D/g, ''))}
        />
      </div>
    </label>
  );
}
