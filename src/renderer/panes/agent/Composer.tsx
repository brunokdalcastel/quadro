import { forwardRef, useImperativeHandle, useRef, useState } from 'react';
import { imagesBase64Size, MAX_IMAGES, MAX_TOTAL_IMAGES_BASE64 } from '../../../shared/images.js';
import { Icon } from '../../components/Icon.js';
import { useStore } from '../../state/store.js';
import { prepareImage, roomLeft, type Attachment } from './images.js';
import { PromptPicker } from './PromptPicker.js';

const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export type OutgoingImage = Pick<Attachment, 'mediaType' | 'data'> & { thumb?: string };

export interface ComposerHandle {
  focus(): void;
  /** Replaces the draft and puts the cursor at its end. */
  setDraft(text: string): void;
}

interface Props {
  disabled: boolean;
  placeholder: string;
  /** Shown instead of the placeholder while disabled. */
  disabledPlaceholder: string;
  /** Rejecting restores the draft. */
  onSend(text: string, images: OutgoingImage[]): Promise<void>;
}

/** Message box: textarea, image attachments (clip, paste, drop), prompt picker and Send. */
export const Composer = forwardRef<ComposerHandle, Props>(function Composer({ disabled, placeholder, disabledPlaceholder, onSend }, ref) {
  const setError = useStore((s) => s.setError);
  const [text, setText] = useState('');
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const attachmentsRef = useRef<Attachment[]>([]);
  attachmentsRef.current = attachments;

  useImperativeHandle(
    ref,
    () => ({
      focus: () => area.current?.focus(),
      setDraft: (t: string) => {
        setText(t);
        requestAnimationFrame(() => {
          const el = area.current;
          if (!el) return;
          el.focus();
          el.setSelectionRange(t.length, t.length);
        });
      },
    }),
    [],
  );

  const addFiles = (files: File[]): void => {
    const images = files.filter((f) => f.type.startsWith('image/'));
    if (images.length === 0) return;
    const room = roomLeft(attachmentsRef.current.length);
    if (room === 0) {
      setError(`No máximo ${MAX_IMAGES} imagens por mensagem.`);
      return;
    }
    if (images.length > room) setError(`No máximo ${MAX_IMAGES} imagens por mensagem; as primeiras ${room} foram anexadas.`);
    for (const f of images.slice(0, room)) {
      prepareImage(f).then(
        (a) => {
          const cur = attachmentsRef.current;
          if (cur.length >= MAX_IMAGES) return;
          if (imagesBase64Size(cur) + a.data.length > MAX_TOTAL_IMAGES_BASE64) {
            setError('As imagens passaram do tamanho máximo de uma mensagem; envie as outras na próxima.');
            return;
          }
          // Several images finish decoding before the next render: keep the ref current between them.
          attachmentsRef.current = [...cur, a];
          setAttachments(attachmentsRef.current);
        },
        (e: unknown) => setError(errMsg(e)),
      );
    }
  };

  const send = (): void => {
    const t = text.trim();
    const imgs = attachments;
    if (t === '' && imgs.length === 0) return;
    setText('');
    setAttachments([]);
    onSend(
      t,
      imgs.map(({ mediaType, data, thumb }) => ({ mediaType, data, ...(thumb !== undefined && { thumb }) })),
    ).catch(() => {
      setText(t);
      setAttachments(imgs);
    });
  };

  return (
    <>
      {attachments.length > 0 && (
        <div className="ag-attach">
          {attachments.map((a) => (
            <div key={a.id} className="ag-attach-item" title={a.name}>
              <img src={a.thumb} alt={a.name} />
              <button title="Remover imagem" onClick={() => setAttachments((cur) => cur.filter((x) => x.id !== a.id))}>
                ×
              </button>
            </div>
          ))}
        </div>
      )}
      <div
        className={`ag-input${dragging ? ' dragging' : ''}`}
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes('Files')) {
            e.preventDefault();
            setDragging(true);
          }
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          setDragging(false);
          if (e.dataTransfer.files.length === 0) return;
          e.preventDefault();
          addFiles([...e.dataTransfer.files]);
        }}
      >
        <input
          ref={fileInput}
          type="file"
          accept="image/png,image/jpeg,image/gif,image/webp"
          multiple
          hidden
          onChange={(e) => {
            addFiles([...(e.target.files ?? [])]);
            e.target.value = '';
          }}
        />
        <textarea
          data-testid="composer-input"
          ref={area}
          value={text}
          disabled={disabled}
          placeholder={disabled ? disabledPlaceholder : placeholder}
          onChange={(e) => setText(e.target.value)}
          onPaste={(e) => {
            const files = [...e.clipboardData.files].filter((f) => f.type.startsWith('image/'));
            if (files.length > 0) {
              e.preventDefault();
              addFiles(files);
            }
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              send();
            }
          }}
          rows={2}
        />
        <div className="ag-input-actions">
          <button className="ag-icon-btn" title="Anexar imagem (ou cole / arraste aqui)" disabled={disabled} onClick={() => fileInput.current?.click()}>
            <Icon name="clip" />
          </button>
          <PromptPicker disabled={disabled} onPick={(body) => setText((cur) => (cur.trim() === '' ? body : `${cur}\n\n${body}`))} />
          <button className="primary ag-send" data-testid="composer-send" disabled={disabled || (text.trim() === '' && attachments.length === 0)} onClick={send}>
            Enviar
          </button>
        </div>
      </div>
    </>
  );
});
