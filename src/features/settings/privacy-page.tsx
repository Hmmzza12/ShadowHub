import type { ReactNode } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { Button } from '@/components/feedback/button'
import { cloudIpc } from '@/lib/cloud-ipc'
import { diagnosticIpc } from '@/lib/ipc'
import { RA_QUERY, raIpc } from '@/lib/ra-ipc'
import { VERSION_SETTINGS_KEY, versionIpc } from '@/lib/version-ipc'
import { DiagnosticLogPanel } from './diagnostic-log-panel'
import { ExportDiagnostics } from './export-diagnostics'
import { useProviderKeys } from './key-status'
import { Chip, SettingRow, SettingsSection } from './settings-controls'

const LISTS_SENT =
  'When a game’s public achievement list is needed, its Steam app number and your Windows language go to SHADOW HUB’s server, hosted on Cloudflare.'
const LISTS_NOT_SENT = 'No account, game names or play history are sent.'
// The beta asks the lists-only server (cloud/src/lists-gate.ts): the code of an address goes with the second hourly
// clean-up after it was made, lists 30 days after their 7, and the free database's own backups after 7 days.
const LISTS_SERVER = `${LISTS_SENT} The server sees your IP address but doesn’t save it. When it has to ask Steam for a list, it keeps a code made from your IP address, to share the limit fairly. The code is deleted within 3 hours, and from Cloudflare’s backups after 7 days. Lists are kept for about 37 days at most and say nothing about you. ${LISTS_NOT_SENT}`
// The full Cloud (cloud/src/limits.ts).
const LISTS_CLOUD = `${LISTS_SENT} The server sees your IP address and keeps only a hash of it for about a day. ${LISTS_NOT_SENT}`

/**
 * Privacy & diagnostics: every service the app contacts, what it is sent and when. Each row was checked
 * against the code that makes the request; change the row when that code changes. A row says "Automatic",
 * "When you use it", or On / Off for what needs the person's own key or account.
 */
export function PrivacyPage() {
  const open = useMutation({ mutationFn: diagnosticIpc.openFolder })
  const keys = useProviderKeys()
  const saved = (id: 'steam' | 'steamgriddb' | 'igdb') =>
    keys.byId(id)?.state === 'saved'
  const retro = useQuery({
    queryKey: RA_QUERY,
    queryFn: raIpc.status,
    retry: false,
  })
  const cloud = useQuery({
    queryKey: ['cloud', 'view'],
    queryFn: cloudIpc.view,
    retry: false,
    enabled: !__BETA__,
  })
  const versions = useQuery({
    queryKey: VERSION_SETTINGS_KEY,
    queryFn: versionIpc.settings,
    retry: false,
  })
  const looks = versions.data?.available === true
  // The builds that name SHADOW HUB's server are the only ones that ask it for lists.
  const lists = __CLOUD_ENDPOINT__ !== ''
  return (
    <>
      <SettingsSection title="What leaves this PC">
        <Sent
          title="Steam’s public store"
          when="Automatic"
          description="Pictures, game details and how rare each achievement is, asked for by Steam app number. The names of your games from other stores are sent to Steam’s search, to find their pictures and details. Opening a game or the Store also loads reviews, news, player counts and prices for your Windows region."
        />
        <Sent
          title="Trailers"
          when="Automatic"
          description="A game’s trailer loads from Steam’s video server when you open the game’s page, and in Shadow Mode when you stay on a game for a moment. Steam’s server sees your IP address and which trailer it is. When Steam lists no trailer for your Windows region, the app asks Steam’s US store for one, by app number. Never offline, with Reduce motion or while a game runs. You can turn the Shadow Mode ones off in Settings › Appearance."
        />
        <Sent
          title="Your Steam account"
          when={saved('steam')}
          description="Only with your own Steam key. Steam is asked for the games you own and your achievements, with your SteamID and key."
        />
        <Sent
          title="Epic Games"
          when="Automatic"
          description="Covers of your Epic games come from Epic’s picture server. The free games list, for your Windows region, loads when you open the Store. Your Epic account is never read."
        />
        <Sent
          title="GOG"
          when="When you use it"
          description="GOG’s public catalogue is asked for a game’s pictures, by its GOG number, when you open Store in the artwork picker."
        />
        <Sent
          title="Web picture search"
          when="When you use it"
          description="The words you search for go to DuckDuckGo, and to Google if that finds nothing. The pictures load from the sites that host them."
        />
        <Sent
          title="SteamGridDB and IGDB"
          when={saved('steamgriddb') || saved('igdb')}
          description="Only with your own keys. They are asked for pictures and details by game name or number. IGDB signs in through Twitch."
        />
        <Sent
          title="RetroAchievements"
          when={retro.data?.state === 'connected'}
          description="Only when you connect it. Your own username and key ask for your progress when you press Refresh on a game’s achievements, and after you play an emulator game. ROM files are matched on this PC: their hashes are never sent."
        />
        <Sent
          title="Achievement lists"
          when={lists ? 'Automatic' : false}
          description={`${__BETA__ ? LISTS_SERVER : LISTS_CLOUD}${lists ? '' : ' This version of the app doesn’t use it.'}`}
        />
        <Sent
          title="New versions"
          when={looks && versions.data?.enabled ? 'Automatic' : false}
          description={`At most once a day, and when you press Check now, the app reads a small public file with the latest version number. It sends nothing about you, your PC or your games.${looks ? ' You can turn it off in Settings › System.' : ' This version of the app doesn’t use it.'}`}
        />
        <Sent
          title="Cloud"
          when={!!cloud.data?.account}
          description={
            __BETA__
              ? 'Arrives after the beta. Nothing is sent.'
              : 'Only when signed in. Saves and library are encrypted on this PC first. Your email address, your PCs’ names, and the sizes and dates of what you store are not encrypted.'
          }
        />
        <Sent
          title="Crash reports"
          when="None"
          description="SHADOW HUB doesn’t send crash reports or usage data."
        />
      </SettingsSection>
      <p className="sh-set-note">
        Every service also sees your IP address, like any website. Links you
        press open in your browser.
      </p>
      <SettingsSection title="What stays on this PC">
        <SettingRow
          title="RPCS3 trophies and local achievement files"
          description="Read on this PC only. Their contents are never uploaded and the files are never changed."
        />
        <SettingRow
          title="Your keys"
          description="Kept in Windows Credential Manager, and sent only to the service they belong to."
        />
      </SettingsSection>
      <SettingsSection title="Diagnostics">
        <SettingRow
          title="Logs"
          description="Kept on this PC, the newest 4 MB at most. Useful when something goes wrong."
        >
          <Button variant="secondary" onClick={() => open.mutate()}>
            Open logs folder
          </Button>
        </SettingRow>
        <SettingRow
          title="Export diagnostics"
          description="Makes a zip with logs, versions and a few settings for a bug report. You see the file list first, and you choose where to send it."
        >
          <ExportDiagnostics />
        </SettingRow>
        <SettingRow title="Recent log entries" extra={<DiagnosticLogPanel />} />
      </SettingsSection>
      {open.error ? (
        <p className="sh-set-error" role="alert">
          {openError(open.error)}
        </p>
      ) : null}
    </>
  )
}

/** One service: when it is contacted in words, or On / Off for what needs a key or an account. */
function Sent({
  title,
  when,
  description,
}: {
  title: string
  when: string | boolean
  description: ReactNode
}) {
  return (
    <SettingRow title={title} description={description}>
      {typeof when === 'string' ? (
        <Chip tone={when === 'Automatic' ? 'info' : undefined}>{when}</Chip>
      ) : (
        <Chip tone={when ? 'ok' : undefined}>{when ? 'On' : 'Off'}</Chip>
      )}
    </SettingRow>
  )
}

function openError(cause: unknown) {
  return typeof cause === 'string' && cause.length > 0
    ? cause
    : 'The logs folder could not be opened.'
}
