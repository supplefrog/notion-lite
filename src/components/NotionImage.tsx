import { useEffect, useRef, useState } from "react";
import type { CanonicalBlock, ImageBlockData } from "../../shared/types";
import { api } from "../lib/api";
import { Icon } from "./Icons";
import { Modal } from "./Modal";

function ImageFrame({ blockId, initialUrl, expired, caption }: {
  blockId?: string; initialUrl: string; expired: boolean; caption: string;
}) {
  const [url, setUrl] = useState(expired ? "" : initialUrl);
  const [status, setStatus] = useState<"loading" | "ready" | "unavailable">("loading");
  const [zoom, setZoom] = useState<"open" | "closing">();
  const automaticAttempt = useRef(false);
  const mounted = useRef(false);

  async function recover(manual = false) {
    if (!blockId || (!manual && automaticAttempt.current) || !navigator.onLine) {
      setStatus("unavailable");
      return;
    }
    automaticAttempt.current = true;
    setStatus("loading");
    setUrl("");
    try {
      const fresh = await api.blockImage(blockId);
      if (mounted.current) setUrl(fresh.url);
    } catch {
      if (mounted.current) setStatus("unavailable");
    }
  }

  useEffect(() => {
    mounted.current = true;
    if (expired) void recover();
    else if (!initialUrl) setStatus("unavailable");
    return () => { mounted.current = false; };
  }, []);

  return <figure className="notion-image">
    {status === "unavailable" ? <div className="image-placeholder">
      <Icon name="image" /> <span>{navigator.onLine ? "Image unavailable" : "Image unavailable offline"}</span>
      {blockId && <button className="button" type="button" onClick={() => { void recover(true); }}>Retry image</button>}
      {!blockId && initialUrl && <button className="button" type="button" onClick={() => setStatus("loading")}>Retry image</button>}
    </div> : <button type="button" className="image-frame" data-loading={status === "loading"}
      disabled={status !== "ready"} aria-label={caption ? "Zoom image: " + caption : "Zoom image"} onClick={() => setZoom("open")}>
      {url && <img src={url} alt={caption || "Note image"} onLoad={() => setStatus("ready")}
        onError={() => { void recover(); }} decoding="async" referrerPolicy="no-referrer" />}
    </button>}
    {caption && <figcaption>{caption}</figcaption>}
    {zoom && <Modal title="Image" open={zoom === "open"} close={() => setZoom("closing")}
      onExited={() => setZoom(undefined)} className="lightbox">
      <img src={url} alt={caption || "Note image"} referrerPolicy="no-referrer" />
    </Modal>}
  </figure>;
}

export function NotionImage({ source, blocks, image, caption }: {
  source: string; blocks: CanonicalBlock[]; image?: ImageBlockData; caption?: string;
}) {
  const token = /^notion-block-image:\/\/(.+)$/.exec(source);
  const blockId = token?.[1];
  const matching = blockId ? blocks.find((block) => block.id === blockId) : undefined;
  const data = image ?? (matching?.kind === "editable" ? matching.image : undefined);
  const initialUrl = data?.url || (blockId ? "" : source);
  const expired = !!data?.expiryTime && Date.parse(data.expiryTime) <= Date.now();
  const text = caption ?? data?.caption.map((span) => span.text).join("") ?? "";

  return <ImageFrame key={blockId + "|" + initialUrl} blockId={blockId} initialUrl={initialUrl} expired={expired} caption={text} />;
}
