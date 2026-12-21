import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Dialog } from "./GameUi";

const loadQrDecoder = async (): Promise<typeof import("jsqr")["default"]> => {
  const module = await import("jsqr");
  return module.default;
};
import { useLanguage, useTranslation } from "../localization";
import { appTranslations } from "../translations/app";
import { parseInvitationUrl } from "../multiplayer/invitation";
import { isNativeMobileApp, NATIVE_SCAN_CLOSED_EVENT, requestNativeQrScan } from "../nativeBridge";

type ScanNotice = "scanning" | "joining" | "invalid" | "foreign";
type CameraFailure = "permission" | "unavailable" | null;

/** Scans the host's invitation QR with this device's camera and opens the join flow. */
export function ScanToJoin({ onClose }: { onClose: () => void }) {
  const { language } = useLanguage();
  const translateText = useTranslation(appTranslations);
  const videoReference = useRef<HTMLVideoElement>(null);
  const [cameraFailure, setCameraFailure] = useState<CameraFailure>(null);
  const [notice, setNotice] = useState<ScanNotice>("scanning");
  const nativeMobileApp = isNativeMobileApp();

  const handleClose = useEffectEvent(() => onClose());

  useEffect(() => {
    if (!nativeMobileApp) return;
    window.addEventListener(NATIVE_SCAN_CLOSED_EVENT, handleClose);
    requestNativeQrScan(language);
    return () => {
      window.removeEventListener(NATIVE_SCAN_CLOSED_EVENT, handleClose);
    };
  }, [language, nativeMobileApp]);

  useEffect(() => {
    if (nativeMobileApp) return;
    const video = videoReference.current;
    if (!video) return;
    let stream: MediaStream | null = null;
    let timer: number | undefined;
    let cancelled = false;
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d", { willReadFrequently: true });
    const scan = (decodeQr: typeof import("jsqr")["default"]): boolean => {
      if (!video.videoWidth || !context) return true;
      const scale = Math.min(1, 480 / Math.max(video.videoWidth, video.videoHeight));
      const nextWidth = Math.round(video.videoWidth * scale);
      const nextHeight = Math.round(video.videoHeight * scale);
      if (canvas.width !== nextWidth) canvas.width = nextWidth;
      if (canvas.height !== nextHeight) canvas.height = nextHeight;
      context.drawImage(video, 0, 0, nextWidth, nextHeight);
      const image = context.getImageData(0, 0, nextWidth, nextHeight);
      const code = decodeQr(image.data, image.width, image.height, { inversionAttempts: "attemptBoth" });
      if (!code) return true;
      const invitation = parseInvitationUrl(code.data);
      if (!invitation) {
        setNotice("invalid");
        return true;
      }
      const isValidatedLocalInvitation = Boolean(
        invitation.localServer &&
        invitation.url.protocol === "http:" &&
        invitation.url.host === invitation.localServer,
      );
      if (invitation.url.origin !== window.location.origin && !isValidatedLocalInvitation) {
        setNotice("foreign");
        return true;
      }
      setNotice("joining");
      window.location.assign(invitation.url.href);
      return false;
    };
    const scheduleScan = (decodeQr: typeof import("jsqr")["default"]) => {
      if (cancelled) return;
      timer = window.setTimeout(() => {
        if (cancelled) return;
        if (scan(decodeQr) && !cancelled) scheduleScan(decodeQr);
      }, 250);
    };
    const start = async () => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraFailure("unavailable");
        return;
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: "environment" },
          audio: false,
        });
      } catch (failure) {
        if (cancelled) return;
        setCameraFailure(
          failure instanceof DOMException && (failure.name === "NotAllowedError" || failure.name === "SecurityError")
            ? "permission"
            : "unavailable",
        );
        return;
      }
      if (cancelled) {
        stream.getTracks().forEach(track => track.stop());
        return;
      }
      video.srcObject = stream;
      const [decodeQr] = await Promise.all([loadQrDecoder(), video.play().catch(() => {})]);
      if (cancelled || !decodeQr) {
        stream.getTracks().forEach(track => track.stop());
        video.srcObject = null;
        return;
      }
      scheduleScan(decodeQr);
    };
    void start();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      stream?.getTracks().forEach(track => track.stop());
      video.srcObject = null;
    };
  }, [nativeMobileApp]);

  if (nativeMobileApp) return null;

  return (
    <Dialog title={translateText("Scan to join a board")} onClose={onClose}>
      {cameraFailure ? (
        <p role="alert" className="text-sm leading-6 text-clay">
          {translateText(cameraFailure === "permission"
            ? "Allow camera access to scan, or use your phone's camera app on the host's code."
            : "In-app scanning needs camera access over HTTPS. Use your phone's camera app on the host's code instead.")}
        </p>
      ) : (
        <>
          <div className="relative overflow-hidden rounded-xl bg-ink">
            <video ref={videoReference} muted playsInline className="aspect-square w-full object-cover" />
            {notice === "joining" && (
              <p role="status" className="absolute inset-0 flex items-center justify-center bg-ink/60 p-6 text-center font-serif text-xl text-white">
                {translateText("Invitation found. Joining...")}
              </p>
            )}
          </div>
          <p aria-live="polite" className={`mt-4 text-sm leading-6 ${notice === "scanning" ? "text-muted" : "text-clay"}`}>
            {translateText(notice === "invalid"
              ? "This code is not a Catania invitation."
              : notice === "foreign"
                ? "This invitation belongs to another address. Scan the code on this game's host screen."
                : "Point your camera at the invitation code on the host's screen.")}
          </p>
        </>
      )}
    </Dialog>
  );
}
