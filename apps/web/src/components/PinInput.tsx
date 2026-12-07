'use client';

import { useState, type Ref } from 'react';
import { Eye, EyeOff } from 'lucide-react';

export function PinInput({
  value,
  onChange,
  placeholder = '6-digit PIN',
  required = true,
  leftIcon,
  inputClassName = 'w-full rounded-xl border border-slate-200 py-2.5 px-3 text-sm outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100',
  allowNonNumeric = false,
  maxLength = 6,
  ariaLabel,
  inputRef,
}: {
  value: string;
  onChange: (nextValue: string) => void;
  placeholder?: string;
  required?: boolean;
  leftIcon?: React.ReactNode;
  inputClassName?: string;
  allowNonNumeric?: boolean;
  maxLength?: number;
  ariaLabel?: string;
  inputRef?: Ref<HTMLInputElement>;
}) {
  const [visible, setVisible] = useState(false);

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const raw = e.target.value;
    if (allowNonNumeric) {
      onChange(raw);
      return;
    }
    const cleaned = raw.replace(/\D/g, '').slice(0, maxLength);
    onChange(cleaned);
  };

  return (
    <div className="relative">
      {leftIcon && (
        <div className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400">
          {leftIcon}
        </div>
      )}
      <input
        ref={inputRef}
        type={visible ? 'text' : 'password'}
        inputMode={allowNonNumeric ? 'text' : 'numeric'}
        maxLength={allowNonNumeric ? undefined : maxLength}
        pattern={allowNonNumeric ? undefined : `\\d{${maxLength}}`}
        required={required}
        aria-label={ariaLabel || placeholder}
        value={value}
        onChange={handleChange}
        placeholder={placeholder}
        className={`${inputClassName} ${leftIcon ? 'pl-9' : ''} pr-10`}
      />
      <button
        type="button"
        onClick={() => setVisible((v) => !v)}
        aria-label={visible ? 'Hide PIN' : 'Show PIN'}
        title={visible ? 'Hide PIN' : 'Show PIN'}
        className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-slate-400 hover:text-slate-600"
      >
        {visible ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
      </button>
    </div>
  );
}
