'use client';

import { useEffect, useRef, useState } from 'react';
import {
  Briefcase,
  Cake,
  Camera,
  CheckCircle2,
  Mail,
  Phone,
  PhoneCall,
  Save,
  Trash2,
  User,
} from 'lucide-react';
import {
  formatDobDisplay,
  isValidEmail,
  normalizeDateInput,
  normalizeTenDigitPhone,
  PHONE_FORMAT_ERROR,
  sanitizeTenDigitPhoneInput,
  type SessionUser,
} from '@attendance/shared';
import { ApiError, apiRequest, resolveFileUrl } from '@/lib/api';

interface EmployeeProfileTabProps {
  user: SessionUser;
  empCode?: string;
  phone?: string;
  shiftName?: string | null;
  onProfileUpdated: () => Promise<void>;
}

interface ProfileResponse {
  profile: {
    id: string;
    emp_code: string;
    name: string;
    phone: string;
    shift_name: string | null;
    date_of_birth: string | null;
    date_of_joining: string | null;
    email: string | null;
    emergency_contact: string | null;
    profile_photo_url: string | null;
  };
}

async function resizeProfileImageToJpeg(file: File, size = 512): Promise<Blob> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Invalid or unsupported image file'));
      el.src = objectUrl;
    });

    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas unavailable');

    const minDim = Math.min(img.width, img.height);
    const sx = Math.max(0, Math.round((img.width - minDim) / 2));
    const sy = Math.max(0, Math.round((img.height - minDim) / 2));
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, size, size);
    ctx.drawImage(img, sx, sy, minDim, minDim, 0, 0, size, size);

    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error('Failed to process image'))),
        'image/jpeg',
        0.88
      )
    );
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export function EmployeeProfileTab({
  user,
  empCode,
  phone,
  shiftName,
  onProfileUpdated,
}: EmployeeProfileTabProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [dobInput, setDobInput] = useState(() => formatDobDisplay(user.date_of_birth));
  const [dojInput, setDojInput] = useState(() => formatDobDisplay(user.date_of_joining));
  const [emailInput, setEmailInput] = useState(() => user.email || '');
  const [emergencyInput, setEmergencyInput] = useState(() => user.emergency_contact || '');
  const [photoUrl, setPhotoUrl] = useState<string | null>(() => user.profile_photo_url ?? null);
  const [identity, setIdentity] = useState({
    empCode: empCode || '',
    phone: phone || '',
    shiftName: shiftName ?? null,
  });

  const [saving, setSaving] = useState(false);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    apiRequest<ProfileResponse>('/api/me/profile')
      .then((res) => {
        if (!active) return;
        const p = res.profile;
        setDobInput(formatDobDisplay(p.date_of_birth));
        setDojInput(formatDobDisplay(p.date_of_joining));
        setEmailInput(p.email || '');
        setEmergencyInput(p.emergency_contact || '');
        setPhotoUrl(p.profile_photo_url);
        setIdentity({
          empCode: p.emp_code,
          phone: p.phone,
          shiftName: p.shift_name,
        });
      })
      .catch(() => {
        // Fallback to session/status props already populated
      });
    return () => {
      active = false;
    };
  }, []);

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSavedMsg(null);
    const trimmedDoj = dojInput.trim();
    if (trimmedDoj && !normalizeDateInput(trimmedDoj)) {
      setError('Date of joining must be a valid DD-MM-YYYY date');
      return;
    }
    const trimmedEmail = emailInput.trim();
    if (trimmedEmail && !isValidEmail(trimmedEmail)) {
      setError('Please enter a valid email address (e.g. name@company.com)');
      return;
    }
    const trimmedEmergency = emergencyInput.trim();
    if (trimmedEmergency && !normalizeTenDigitPhone(trimmedEmergency)) {
      setError(PHONE_FORMAT_ERROR);
      return;
    }
    setSaving(true);
    try {
      await apiRequest('/api/me/profile', {
        method: 'PATCH',
        body: JSON.stringify({
          date_of_birth: dobInput.trim() || null,
          date_of_joining: dojInput.trim() || null,
          email: emailInput.trim() || null,
          emergency_contact: emergencyInput.trim() || null,
        }),
      });
      await onProfileUpdated();
      setSavedMsg('Profile updated');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update profile');
    } finally {
      setSaving(false);
    }
  };

  const handlePhotoChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setUploadingPhoto(true);
    setError(null);
    setSavedMsg(null);
    try {
      const jpegBlob = await resizeProfileImageToJpeg(file, 512);
      const formData = new FormData();
      formData.append('photo', jpegBlob, 'profile.jpg');
      const res = await apiRequest<{ ok: boolean; profile_photo_url: string | null }>(
        '/api/me/profile/photo',
        {
          method: 'POST',
          body: formData,
        }
      );
      setPhotoUrl(res.profile_photo_url);
      await onProfileUpdated();
      setSavedMsg('Profile photo updated');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to upload profile photo');
    } finally {
      setUploadingPhoto(false);
    }
  };

  const handleRemovePhoto = async () => {
    setUploadingPhoto(true);
    setError(null);
    setSavedMsg(null);
    try {
      await apiRequest('/api/me/profile/photo', { method: 'DELETE' });
      setPhotoUrl(null);
      await onProfileUpdated();
      setSavedMsg('Profile photo removed');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to remove profile photo');
    } finally {
      setUploadingPhoto(false);
    }
  };

  const initials = user.name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() || '')
    .join('');

  return (
    <div className="space-y-4">
      {/* Profile Photo & Identity Card */}
      <div className="rounded-2xl bg-white p-5 shadow-sm">
        <div className="flex items-center gap-4">
          <div className="relative h-16 w-16 shrink-0">
            {photoUrl ? (
              <img
                src={resolveFileUrl(photoUrl)}
                alt={user.name}
                className="h-16 w-16 rounded-full border border-slate-200 object-cover"
              />
            ) : (
              <div className="flex h-16 w-16 items-center justify-center rounded-full bg-slate-900 text-lg font-bold text-white">
                {initials || <User className="h-7 w-7" />}
              </div>
            )}
          </div>
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-base font-bold text-slate-900">{user.name}</h2>
            <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500">
              {identity.empCode && <span>ID: {identity.empCode}</span>}
              {identity.phone && (
                <span className="inline-flex items-center gap-1">
                  <Phone className="h-3 w-3" />
                  {identity.phone}
                </span>
              )}
              {identity.shiftName && <span>Shift: {identity.shiftName}</span>}
            </div>
            <div className="mt-2.5 flex flex-wrap items-center gap-2">
              <input
                ref={fileInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                onChange={(e) => void handlePhotoChange(e)}
                className="hidden"
              />
              <button
                type="button"
                disabled={uploadingPhoto}
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50"
              >
                <Camera className="h-3.5 w-3.5" />
                {uploadingPhoto ? 'Uploading...' : photoUrl ? 'Change Photo' : 'Upload Photo'}
              </button>
              {photoUrl && (
                <button
                  type="button"
                  disabled={uploadingPhoto}
                  onClick={() => void handleRemovePhoto()}
                  className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-red-50 px-2.5 py-1.5 text-xs font-semibold text-red-700 hover:bg-red-100 disabled:opacity-50"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Remove
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Editable Profile Details */}
      <form onSubmit={handleSaveProfile} className="space-y-4 rounded-2xl bg-white p-5 shadow-sm">
        <div>
          <h3 className="text-sm font-bold text-slate-900">Personal Details</h3>
          <p className="mt-0.5 text-xs text-slate-500">
            All fields below are optional. Add your birthday to receive a greeting on your special day.
          </p>
        </div>

        {error && (
          <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
            {error}
          </div>
        )}
        {savedMsg && (
          <div className="flex items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-700">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>{savedMsg}</span>
          </div>
        )}

        <label className="block text-xs font-medium text-slate-700">
          <span className="inline-flex items-center gap-1.5">
            <Cake className="h-3.5 w-3.5 text-pink-500" />
            Date of Birth (DD-MM or DD-MM-YYYY)
          </span>
          <input
            type="text"
            inputMode="numeric"
            value={dobInput}
            onChange={(e) => setDobInput(e.target.value)}
            className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
          />
          <span className="mt-1 block text-[11px] text-slate-400">
            You can omit the birth year by entering DD-MM (e.g. 14-05).
          </span>
        </label>

        <label className="block text-xs font-medium text-slate-700">
          <span className="inline-flex items-center gap-1.5">
            <Briefcase className="h-3.5 w-3.5 text-blue-500" />
            Date of Joining (DD-MM-YYYY)
          </span>
          <input
            type="text"
            inputMode="numeric"
            value={dojInput}
            onChange={(e) => setDojInput(e.target.value)}
            className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
          />
        </label>

        <label className="block text-xs font-medium text-slate-700">
          <span className="inline-flex items-center gap-1.5">
            <Mail className="h-3.5 w-3.5 text-slate-500" />
            Email ID
          </span>
          <input
            type="email"
            placeholder="you@example.com"
            value={emailInput}
            onChange={(e) => setEmailInput(e.target.value)}
            className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
          />
        </label>

        <label className="block text-xs font-medium text-slate-700">
          <span className="inline-flex items-center gap-1.5">
            <PhoneCall className="h-3.5 w-3.5 text-amber-600" />
            Emergency Contact
          </span>
          <input
            type="tel"
            inputMode="numeric"
            maxLength={10}
            value={emergencyInput}
            onChange={(e) => setEmergencyInput(sanitizeTenDigitPhoneInput(e.target.value))}
            className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
          />
        </label>

        <div className="flex justify-end pt-1">
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
          >
            <Save className="h-4 w-4" />
            {saving ? 'Saving...' : 'Save Profile'}
          </button>
        </div>
      </form>
    </div>
  );
}
