import { Button, buttonClass } from '@easybau/ui'
import { useState } from 'react'
import { type ApiError, apiWithEtag, mutate } from './api'
import { t } from './i18n'
import { useOnline, useWaitingPhoto } from './offline/client'

interface Photo {
  fileId: string
  filename: string
  caption?: string | null
}
/** A photo taken offline that waits in the outbox (ADR 0010). */
type LocalPhoto = Photo & { pending?: boolean }

interface PhotoRecord {
  photos: Photo[]
  photoCount: number
}

/**
 * Photos of a report or a Mangel: taken with the camera, stored in the Ablage (folder „Fotos“),
 * offline into the outbox. `resource` is the record's own path; uploads go to `…/photos/upload`.
 */
export function PhotoPanel<T extends PhotoRecord>({
  record,
  resource,
  views = [],
  editable,
  removable = true,
  apply,
  setError,
}: {
  record: T
  resource: string
  /** Lists showing the number of photos: stay local until the photo is transferred. */
  views?: string[]
  editable: boolean
  /** False: photos can be added, but none taken away. */
  removable?: boolean
  apply: (r: { data: T; etag: string | null }) => void
  setError: (message: string | null) => void
}) {
  const [uploading, setUploading] = useState(false)
  const online = useOnline()
  const add = async (selected: FileList | null) => {
    // Copy first: the FileList is emptied when the input is reset right after this call.
    const files = selected ? [...selected] : []
    if (!files.length) return
    setUploading(true)
    setError(null)
    try {
      let latest: { data: T; etag: string | null } | null = null
      for (const file of files) {
        const filename = file.name || 'Foto.jpg'
        latest = await mutate<T>({
          method: 'POST',
          path: `${resource}/photos/upload?${new URLSearchParams({ filename })}`,
          blob: file,
          resource,
          label: `${t('d.photo')}: ${filename}`,
          optimistic: (current) => {
            const base = current ?? record
            const photo: LocalPhoto = {
              fileId: `local-${crypto.randomUUID()}`,
              filename,
              caption: null,
              pending: true,
            }
            return { ...base, photos: [...base.photos, photo], photoCount: base.photoCount + 1 }
          },
          alsoUpdate: views.map((view) => ({ resource: view, apply: (list) => list })),
        })
      }
      if (latest) apply(latest)
    } catch (err) {
      setError((err as ApiError).message)
    } finally {
      setUploading(false)
    }
  }
  const remove = async (fileId: string) => {
    try {
      apply(await apiWithEtag<T>('DELETE', `${resource}/photos/${fileId}`))
    } catch (err) {
      setError((err as ApiError).message)
    }
  }
  return (
    <div className="panel">
      <h2>{t('d.section.photos')}</h2>
      {record.photos.length ? (
        <ul className="file-grid">
          {record.photos.map((p) =>
            (p as LocalPhoto).pending ? (
              <WaitingPhoto key={p.fileId} resource={resource} filename={p.filename} />
            ) : (
              <li key={p.fileId} className="file-card">
                <a
                  className="file-preview"
                  href={`/api/v1/files/${p.fileId}/content`}
                  target="_blank"
                  rel="noopener"
                >
                  <img
                    src={`/api/v1/files/${p.fileId}/content`}
                    alt={p.caption ?? p.filename}
                    loading="lazy"
                  />
                </a>
                <span className="file-info">{p.caption ?? p.filename}</span>
                {editable && removable && online ? (
                  <Button
                    type="button"
                    variant="ghost"
                    width="natural"
                    size="small"
                    danger
                    onClick={() => remove(p.fileId)}
                  >
                    {t('d.photo.remove')}
                  </Button>
                ) : null}
              </li>
            ),
          )}
        </ul>
      ) : null}
      {editable ? (
        <label
          className={buttonClass({ variant: 'ghost', width: 'natural', className: 'file-button' })}
        >
          {uploading ? t('d.photo.uploading') : t('d.photo.add')}
          <input
            type="file"
            accept="image/*"
            capture="environment"
            multiple
            className="visually-hidden"
            disabled={uploading}
            onChange={(e) => {
              add(e.target.files)
              e.target.value = ''
            }}
          />
        </label>
      ) : null}
    </div>
  )
}

/** A photo still waiting in the outbox: shown from the device until it is transferred. */
function WaitingPhoto({ resource, filename }: { resource: string; filename: string }) {
  const url = useWaitingPhoto(resource, filename)
  return (
    <li className="file-card">
      {url ? (
        <span className="file-preview">
          <img src={url} alt={filename} />
        </span>
      ) : (
        <span className="file-preview file-kind">{t('d.photo')}</span>
      )}
      <span className="file-info">
        {filename}
        <span className="not-synced block">{t('off.notSynced')}</span>
      </span>
    </li>
  )
}
