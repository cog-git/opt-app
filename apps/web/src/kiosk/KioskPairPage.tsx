/**
 * Device pairing — a one-time setup step that turns this browser into a
 * standing kiosk for a specific organisation, with no human staying logged
 * in. An admin mints a short-lived, single-use pairing code from the admin
 * console's Kiosks page, shown there as a QR code and as plain text. This
 * page scans that QR with the kiosk's own camera (primary path) or accepts
 * the code typed in by hand (fallback for kiosks with no camera access).
 * Either way it exchanges the code for a long-lived device session
 * (kioskPair), which is what the kiosk then uses on its own to show the
 * right org and serve staff/face data, even unattended.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Button, Field, Logo } from '@opt/ui';
import { kioskPair, getKioskSession, clearKioskSession } from '../api';

function BackIcon() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M19 12H5M12 5l-7 7 7 7" />
    </svg>
  );
}

export function KioskPairPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const codeFromUrl = searchParams.get('code')?.trim().toUpperCase() ?? '';
  const [code, setCode] = useState(codeFromUrl);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [scanning, setScanning] = useState(false);
  const [cameraError, setCameraError] = useState('');
  const paired = getKioskSession();

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const frameRef = useRef<number | null>(null);
  const pairingRef = useRef(false);

  const submitCode = useCallback(
    async (raw: string) => {
      const value = raw.trim();
      if (!value || pairingRef.current) return;
      pairingRef.current = true;
      setBusy(true);
      setError('');
      try {
        await kioskPair(value);
        navigate('/kiosk');
      } catch {
        setError('That code was not recognised — it may be wrong or expired. Generate a new one and try again.');
        pairingRef.current = false;
      } finally {
        setBusy(false);
      }
    },
    [navigate],
  );

  const stopCamera = useCallback(() => {
    if (frameRef.current !== null) {
      cancelAnimationFrame(frameRef.current);
      frameRef.current = null;
    }
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    setScanning(false);
  }, []);

  const startCamera = useCallback(async () => {
    setCameraError('');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
      setScanning(true);

      const tick = () => {
        const video = videoRef.current;
        const canvas = canvasRef.current;
        if (video && canvas && video.readyState === video.HAVE_ENOUGH_DATA) {
          canvas.width = video.videoWidth;
          canvas.height = video.videoHeight;
          const ctx = canvas.getContext('2d');
          if (ctx) {
            ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
            const frame = ctx.getImageData(0, 0, canvas.width, canvas.height);
            const result = jsQR(frame.data, frame.width, frame.height);
            if (result?.data && !pairingRef.current) {
              stopCamera();
              submitCode(result.data);
              return;
            }
          }
        }
        frameRef.current = requestAnimationFrame(tick);
      };
      frameRef.current = requestAnimationFrame(tick);
    } catch {
      setCameraError('Could not access a camera on this device. Enter the code manually below instead.');
      setScanning(false);
    }
  }, [stopCamera, submitCode]);

  useEffect(() => {
    if (paired) return;
    // Scanning the pairing QR with a phone camera opens this page with
    // ?code=... already set — complete pairing straight away instead of
    // also kicking off this device's own camera scan.
    if (codeFromUrl) {
      submitCode(codeFromUrl);
      return;
    }
    startCamera();
    return () => stopCamera();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div style={{ minHeight: '100vh', background: 'var(--porcelain)', display: 'flex', flexDirection: 'column' }}>
      <header style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '26px 40px' }}>
        <Logo color="var(--flora-deep)" height={32} />
        <button
          onClick={() => {
            stopCamera();
            navigate('/kiosk');
          }}
          style={{
            background: 'transparent', border: 0, cursor: 'pointer', color: 'var(--ink)',
            display: 'flex', alignItems: 'center', gap: 8, fontFamily: 'inherit',
            fontSize: 15, fontWeight: 600, padding: '8px 16px', borderRadius: 12,
          }}
        >
          <BackIcon />
          Back
        </button>
      </header>

      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 24, padding: '20px 40px 60px' }}>
        <div style={{ width: '100%', maxWidth: 420 }}>
          <div style={{ textAlign: 'center', marginBottom: 8 }}>
            <h1 style={{ fontSize: 32, fontWeight: 800, letterSpacing: '-.5px', marginBottom: 10 }}>
              Pair this kiosk
            </h1>
            <p style={{ fontSize: 16, color: 'var(--muted)', fontWeight: 500 }}>
              {paired
                ? `Already paired to ${paired.tenant.org}. Pairing again switches this device to a different organisation.`
                : codeFromUrl && busy
                  ? 'Pairing code found in the link — completing pairing…'
                  : 'Generate a pairing code from the admin console (Kiosks page), then scan its QR code or type it in below.'}
            </p>
          </div>

          {scanning && (
            <div style={{ borderRadius: 16, overflow: 'hidden', marginBottom: 16, background: '#000' }}>
              <video ref={videoRef} style={{ width: '100%', display: 'block' }} muted playsInline />
              <canvas ref={canvasRef} style={{ display: 'none' }} />
            </div>
          )}

          {!scanning && !paired && !(codeFromUrl && busy) && (
            <div style={{ marginBottom: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
              {cameraError && (
                <div style={{ color: 'var(--rose-deeper)', fontSize: 14, fontWeight: 600, textAlign: 'center' }}>
                  {cameraError}
                </div>
              )}
              <Button variant="ghost" fullWidth onClick={startCamera}>
                Scan QR code with camera
              </Button>
            </div>
          )}

          <Field
            label="Pairing code"
            placeholder="e.g. 7K3M9QRT"
            value={code}
            onChange={(e) => setCode(e.target.value.toUpperCase())}
            disabled={busy}
          />

          {error && (
            <div style={{ marginTop: 16, color: 'var(--rose-deeper)', fontSize: 14, fontWeight: 600, textAlign: 'center' }}>
              {error}
            </div>
          )}

          <div style={{ marginTop: 26, display: 'flex', flexDirection: 'column', gap: 12 }}>
            <Button
              variant="primary"
              fullWidth
              disabled={!code.trim() || busy}
              style={!code.trim() || busy ? { opacity: 0.5, cursor: 'not-allowed' } : undefined}
              onClick={() => submitCode(code)}
            >
              {busy ? 'Pairing…' : 'Pair device'}
            </Button>
            {paired && (
              <Button
                variant="ghost"
                fullWidth
                onClick={() => {
                  clearKioskSession();
                  navigate('/kiosk');
                }}
              >
                Unpair this device
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
