import { useState } from 'react';
import { CheckCircle2, Loader2, Usb } from 'lucide-react';
import { setUpPhoneOverUsb, usbSetupSupported, UsbSetupError, type UsbStep } from '../../services/usbSetup.js';

const LABEL: Record<UsbStep, string> = {
  connect: 'Tap Allow on the phone’s screen…',
  check: 'Checking the phone…',
  install: 'Installing the app…',
  manage: 'Turning on phone management…',
  register: 'Registering the phone…',
  done: 'USB setup finished. Keep the phone connected to the internet.',
};

const STEPS = [
  'Start the new or reset phone without signing in to any account, and connect it to Wi-Fi.',
  'In Settings, About phone, tap Build number 7 times. Then turn on USB debugging in Developer options.',
  'Connect the phone to this computer or phone with a USB data cable and press the button.',
];

/** Set up the phone over a USB cable. */
export function UsbSetup({ token, serverUrl, disabled = false, onDone }: {
  token: string; serverUrl: string; disabled?: boolean; onDone?: () => void;
}) {
  const [agreed, setAgreed] = useState(false);
  const [step, setStep] = useState<UsbStep | null>(null);
  const [error, setError] = useState('');
  const running = step !== null && step !== 'done';

  const start = async () => {
    setError('');
    try {
      if (await setUpPhoneOverUsb({ token, serverUrl, onStep: setStep })) onDone?.();
      else setStep(null);
    } catch (e) {
      setStep(null);
      setError(e instanceof UsbSetupError ? e.message : 'The USB connection was lost. Check the cable and try again.');
    }
  };

  if (!usbSetupSupported())
    return <p role="alert" className="mt-3 rounded-lg border-2 border-ink-900 bg-sun-100 p-3 text-body font-bold">Open this page in Chrome to set up the phone with a USB cable.</p>;

  return <div className="mt-3 space-y-4 rounded-lg border-2 border-ink-900 bg-white p-4 text-start">
    <ol className="space-y-3">
      {STEPS.map((text, i) => <li key={text} className="flex gap-3 text-body text-ink-900">
        <span className="grid h-7 w-7 shrink-0 place-items-center rounded-md border-2 border-ink-900 bg-sun-400 text-caption font-extrabold" aria-hidden="true">{i + 1}</span>
        <span>{text}</span>
      </li>)}
    </ol>
    <label className="flex items-start gap-2 text-body font-bold text-ink-900"><input type="checkbox" className="mt-1" checked={agreed} disabled={running} onChange={(e) => setAgreed(e.target.checked)} /><span>The customer knows this phone can be locked if installments are not paid, and has agreed.</span></label>
    <button type="button" className="btn-primary w-full justify-center py-3" disabled={disabled || running || !agreed || step === 'done'} onClick={() => void start()}>
      {running ? <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" /> : <Usb className="h-5 w-5" aria-hidden="true" />} Set up phone over USB
    </button>
    {step && <p role="status" className="flex items-center gap-2 text-body font-bold">{step === 'done' && <CheckCircle2 className="h-5 w-5 shrink-0 text-positive-700" aria-hidden="true" />}<span>{LABEL[step]}</span></p>}
    {error && <p role="alert" className="text-body font-bold text-critical-700">{error}</p>}
    <p className="text-caption text-ink-500">Google has not approved this method, and it may not work on every phone model.</p>
  </div>;
}
