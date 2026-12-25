import { useCallback, useEffect, useRef, useState } from 'react';
import { Mic, MicOff, PhoneCall, PhoneOff, Plus, Video, VideoOff, Users } from 'lucide-react';
import { api, errorMessage } from '../api';
import { toast } from '../toast';
import { useRealtime } from '../realtime';
import type { IceServer, Room, RoomParticipant, RoomKind, User } from '../types';
import { Avatar, EmptyState, Modal, Spinner } from './common';
import { classNames } from '../utils';

interface IceServerConfig {
  iceServers: IceServer[];
}

interface PeerEntry {
  pc: RTCPeerConnection;
  pendingCandidates: RTCIceCandidateInit[];
  makingOffer: boolean;
}

export function RoomsView({ user }: { user: User }) {
  const { client } = useRealtime();
  const [rooms, setRooms] = useState<Room[]>([]);
  const [iceServers, setIceServers] = useState<IceServer[]>([]);
  const [loading, setLoading] = useState(true);
  const [showCreate, setShowCreate] = useState(false);
  const [activeRoom, setActiveRoom] = useState<Room | null>(null);

  const reload = useCallback(async () => {
    try {
      const result = await api<{ rooms: Room[]; iceServers: IceServer[] }>('/api/rooms');
      setRooms(result.rooms);
      setIceServers(result.iceServers ?? []);
    } catch (error) {
      toast(errorMessage(error), 'error');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  useEffect(() => {
    const off = client.on('rooms:changed', () => void reload());
    return () => off();
  }, [client, reload]);

  async function createRoom(name: string, kind: RoomKind): Promise<void> {
    try {
      const result = await api<{ room: Room }>('/api/rooms', { method: 'POST', body: { name, kind } });
      toast('Комната создана', 'success');
      setShowCreate(false);
      void reload();
      setActiveRoom(result.room);
    } catch (error) {
      toast(errorMessage(error), 'error');
    }
  }

  async function closeRoom(room: Room): Promise<void> {
    try {
      await api(`/api/rooms/${room.id}/close`, { method: 'POST' });
      toast('Комната закрыта');
      void reload();
    } catch (error) {
      toast(errorMessage(error), 'error');
    }
  }

  if (activeRoom) {
    return (
      <CallScreen
        room={activeRoom}
        user={user}
        iceServers={iceServers}
        onLeave={() => {
          setActiveRoom(null);
          void reload();
        }}
      />
    );
  }

  return (
    <div className="view-container">
      <header className="view-header">
        <h2>
          <PhoneCall size={20} /> Аудио/видео комнаты
        </h2>
        <button type="button" className="button primary" onClick={() => setShowCreate(true)}>
          <Plus size={16} /> Создать комнату
        </button>
      </header>

      {loading ? (
        <Spinner label="Загрузка комнат…" />
      ) : rooms.length === 0 ? (
        <EmptyState icon={<PhoneCall size={36} />} title="Активных комнат нет" hint="Создайте голосовую или видео-конференцию" />
      ) : (
        <ul className="card-list">
          {rooms.map((room) => (
            <li key={room.id} className="room-item">
              <button type="button" className="card-item" onClick={() => setActiveRoom(room)}>
                <span className={classNames('room-kind', room.kind)}>
                  {room.kind === 'video' ? <Video size={18} /> : <Mic size={18} />}
                </span>
                <span className="card-item-body">
                  <strong>{room.name}</strong>
                  <span className="muted small">
                    {room.kind === 'video' ? 'Видеоконференция' : 'Голосовая комната'} · {room.createdByName}
                  </span>
                </span>
                <span className="read-chip read">
                  <Users size={14} /> {room.participants.length}
                </span>
              </button>
              {(room.createdBy === user.id || user.role === 'admin') && (
                <button type="button" className="icon-button danger" title="Закрыть комнату" onClick={() => void closeRoom(room)}>
                  <PhoneOff size={16} />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      {showCreate && (
        <CreateRoomModal onClose={() => setShowCreate(false)} onCreate={(name, kind) => void createRoom(name, kind)} />
      )}
    </div>
  );
}

function CreateRoomModal({ onClose, onCreate }: { onClose: () => void; onCreate: (name: string, kind: RoomKind) => void }) {
  const [name, setName] = useState('');
  const [kind, setKind] = useState<RoomKind>('video');

  return (
    <Modal title="Новая комната" onClose={onClose}>
      <label className="field">
        <span>Название</span>
        <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="Например: Созвон отдела" autoFocus />
      </label>
      <div className="auth-tabs compact">
        <button type="button" className={classNames('auth-tab', kind === 'video' && 'active')} onClick={() => setKind('video')}>
          <Video size={15} /> Видео
        </button>
        <button type="button" className={classNames('auth-tab', kind === 'audio' && 'active')} onClick={() => setKind('audio')}>
          <Mic size={15} /> Аудио
        </button>
      </div>
      <div className="modal-actions">
        <button type="button" className="button" onClick={onClose}>Отмена</button>
        <button type="button" className="button primary" disabled={!name.trim()} onClick={() => onCreate(name.trim(), kind)}>
          Создать и подключиться
        </button>
      </div>
    </Modal>
  );
}

interface CallScreenProps {
  room: Room;
  user: User;
  iceServers: IceServer[];
  onLeave: () => void;
}

function CallScreen({ room, user, iceServers, onLeave }: CallScreenProps) {
  const { client } = useRealtime();
  const [participants, setParticipants] = useState<RoomParticipant[]>([]);
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [remoteStreams, setRemoteStreams] = useState<Map<number, MediaStream>>(new Map());
  const [micOn, setMicOn] = useState(true);
  const [videoOn, setVideoOn] = useState(room.kind === 'video');
  const [mediaError, setMediaError] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(true);

  const peersRef = useRef<Map<number, PeerEntry>>(new Map());
  const localStreamRef = useRef<MediaStream | null>(null);
  const videoOnRef = useRef(videoOn);
  const micOnRef = useRef(micOn);

  videoOnRef.current = videoOn;
  micOnRef.current = micOn;

  const rtcConfig = useCallback((): RTCConfiguration => {
    const servers = iceServers.length > 0 ? iceServers : [{ urls: 'stun:stun.l.google.com:19302' }];
    return { iceServers: servers.map((s) => ({ urls: s.urls, username: s.username, credential: s.credential })) };
  }, [iceServers]);

  const destroyPeer = useCallback((userId: number) => {
    const entry = peersRef.current.get(userId);
    if (entry) {
      entry.pc.onicecandidate = null;
      entry.pc.ontrack = null;
      entry.pc.onconnectionstatechange = null;
      try {
        entry.pc.close();
      } catch {
        // ignore
      }
      peersRef.current.delete(userId);
    }
    setRemoteStreams((prev) => {
      if (!prev.has(userId)) return prev;
      const next = new Map(prev);
      next.delete(userId);
      return next;
    });
  }, []);

  const ensurePeer = useCallback(
    (userId: number): PeerEntry => {
      let entry = peersRef.current.get(userId);
      if (entry) return entry;

      const pc = new RTCPeerConnection(rtcConfig());
      entry = { pc, pendingCandidates: [], makingOffer: false };
      peersRef.current.set(userId, entry);

      const stream = localStreamRef.current;
      if (stream) {
        for (const track of stream.getTracks()) {
          pc.addTrack(track, stream);
        }
      }

      pc.onicecandidate = (event) => {
        if (event.candidate) {
          client.send('rtc:signal', {
            roomId: room.id,
            toUserId: userId,
            data: { candidate: event.candidate.toJSON() },
          });
        }
      };

      pc.ontrack = (event) => {
        const [stream] = event.streams;
        if (!stream) return;
        setRemoteStreams((prev) => {
          const next = new Map(prev);
          next.set(userId, stream);
          return next;
        });
      };

      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'failed') {
          toast(`Соединение с участником ${userId} не удалось`, 'error');
        }
      };

      return entry;
    },
    [client, room.id, rtcConfig],
  );

  const createOfferFor = useCallback(
    async (userId: number) => {
      const entry = ensurePeer(userId);
      if (entry.makingOffer) return;
      try {
        entry.makingOffer = true;
        const offer = await entry.pc.createOffer();
        await entry.pc.setLocalDescription(offer);
        client.send('rtc:signal', { roomId: room.id, toUserId: userId, data: { sdp: offer } });
      } catch (error) {
        console.error('[call] offer failed', error);
      } finally {
        entry.makingOffer = false;
      }
    },
    [client, ensurePeer, room.id],
  );

  const handleSignal = useCallback(
    async (payload: { fromUserId: number; roomId: number; data: any }) => {
      if (payload.roomId !== room.id) return;
      const { fromUserId, data } = payload;

      if (data?.sdp) {
        const entry = ensurePeer(fromUserId);
        const description = data.sdp as RTCSessionDescriptionInit;
        try {
          if (description.type === 'offer') {
            await entry.pc.setRemoteDescription(description);
            // Flush candidates queued before the remote description.
            for (const candidate of entry.pendingCandidates) {
              await entry.pc.addIceCandidate(candidate).catch(() => undefined);
            }
            entry.pendingCandidates = [];
            const answer = await entry.pc.createAnswer();
            await entry.pc.setLocalDescription(answer);
            client.send('rtc:signal', { roomId: room.id, toUserId: fromUserId, data: { sdp: answer } });
          } else if (description.type === 'answer') {
            if (entry.pc.signalingState !== 'stable' && entry.pc.signalingState !== 'have-local-offer') return;
            await entry.pc.setRemoteDescription(description);
            for (const candidate of entry.pendingCandidates) {
              await entry.pc.addIceCandidate(candidate).catch(() => undefined);
            }
            entry.pendingCandidates = [];
          }
        } catch (error) {
          console.error('[call] signal handling failed', error);
        }
        return;
      }

      if (data?.candidate) {
        const entry = peersRef.current.get(fromUserId);
        if (!entry) return;
        try {
          if (entry.pc.remoteDescription) {
            await entry.pc.addIceCandidate(data.candidate as RTCIceCandidateInit);
          } else {
            entry.pendingCandidates.push(data.candidate as RTCIceCandidateInit);
          }
        } catch (error) {
          console.error('[call] addIceCandidate failed', error);
        }
      }
    },
    [client, ensurePeer, room.id],
  );

  // Keep the latest callbacks in refs so socket handlers can be registered once.
  const handleSignalRef = useRef(handleSignal);
  const createOfferForRef = useRef(createOfferFor);
  const destroyPeerRef = useRef(destroyPeer);
  const onLeaveRef = useRef(onLeave);
  const userIdRef = useRef(user.id);
  const roomIdRef = useRef(room.id);
  handleSignalRef.current = handleSignal;
  createOfferForRef.current = createOfferFor;
  destroyPeerRef.current = destroyPeer;
  onLeaveRef.current = onLeave;
  userIdRef.current = user.id;
  roomIdRef.current = room.id;

  // Acquire local media first, then join the room and wire up signaling handlers.
  useEffect(() => {
    let cancelled = false;

    async function acquireAndJoin(): Promise<void> {
      const wantVideo = room.kind === 'video';
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: true,
          video: wantVideo ? { width: { ideal: 1280 }, height: { ideal: 720 } } : false,
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        localStreamRef.current = stream;
        setLocalStream(stream);
      } catch {
        if (!cancelled) {
          setMediaError('Нет доступа к камере/микрофону. Подключение без собственного потока.');
          localStreamRef.current = null;
          setLocalStream(null);
        }
      }
      if (cancelled) return;

      // Register signaling handlers (stable wrappers reading from refs).
      offSignal = client.on('rtc:signal', (payload) => void handleSignalRef.current(payload));
      offState = client.on('room:state', (payload: { roomId: number; participants: RoomParticipant[] }) => {
        if (payload.roomId !== roomIdRef.current) return;
        setParticipants(payload.participants);
        // We are the newcomer: initiate offers to everyone already in the room.
        for (const participant of payload.participants) {
          if (participant.userId === userIdRef.current) continue;
          void createOfferForRef.current(participant.userId);
        }
      });
      offJoined = client.on('room:participant_joined', (payload: { roomId: number; participant: RoomParticipant }) => {
        if (payload.roomId !== roomIdRef.current || payload.participant.userId === userIdRef.current) return;
        setParticipants((prev) => (prev.some((p) => p.userId === payload.participant.userId) ? prev : [...prev, payload.participant]));
        // The newcomer sends us an offer; nothing to do here.
      });
      offUpdated = client.on('room:participant_updated', (payload: { roomId: number; participant: RoomParticipant }) => {
        if (payload.roomId !== roomIdRef.current) return;
        setParticipants((prev) => prev.map((p) => (p.userId === payload.participant.userId ? payload.participant : p)));
      });
      offLeft = client.on('room:participant_left', (payload: { roomId: number; userId: number }) => {
        if (payload.roomId !== roomIdRef.current) return;
        setParticipants((prev) => prev.filter((p) => p.userId !== payload.userId));
        destroyPeerRef.current(payload.userId);
      });
      offClosed = client.on('room:closed', (payload: { roomId: number }) => {
        if (payload.roomId !== roomIdRef.current) return;
        toast('Комната закрыта');
        onLeaveRef.current();
      });

      client.send('room:join', { roomId: room.id, audio: micOnRef.current, video: videoOnRef.current });
      setConnecting(false);
    }

    let offSignal: (() => void) | null = null;
    let offState: (() => void) | null = null;
    let offJoined: (() => void) | null = null;
    let offUpdated: (() => void) | null = null;
    let offLeft: (() => void) | null = null;
    let offClosed: (() => void) | null = null;

    void acquireAndJoin();

    return () => {
      cancelled = true;
      offSignal?.();
      offState?.();
      offJoined?.();
      offUpdated?.();
      offLeft?.();
      offClosed?.();
      client.send('room:leave', { roomId: room.id });
      for (const userId of [...peersRef.current.keys()]) destroyPeerRef.current(userId);
      const stream = localStreamRef.current;
      if (stream) stream.getTracks().forEach((t) => t.stop());
      localStreamRef.current = null;
    };
    // Intentionally run once per room: room.id and room.kind fully determine the session.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, room.id, room.kind]);

  function toggleMic(): void {
    const next = !micOnRef.current;
    setMicOn(next);
    const stream = localStreamRef.current;
    if (stream) {
      for (const track of stream.getAudioTracks()) track.enabled = next;
    }
    client.send('room:media', { roomId: room.id, audio: next, video: videoOnRef.current });
  }

  function toggleVideo(): void {
    const next = !videoOnRef.current;
    setVideoOn(next);
    const stream = localStreamRef.current;
    if (stream) {
      for (const track of stream.getVideoTracks()) track.enabled = next;
    }
    client.send('room:media', { roomId: room.id, audio: micOnRef.current, video: next });
  }

  function leave(): void {
    onLeave();
  }

  const allParticipants: Array<{ id: number; name: string; stream: MediaStream | null; isLocal: boolean }> = [
    { id: user.id, name: `${user.displayName} (вы)`, stream: localStream, isLocal: true },
    ...participants.map((p) => ({ id: p.userId, name: p.displayName, stream: remoteStreams.get(p.userId) ?? null, isLocal: false })),
  ];

  return (
    <div className="call-screen">
      <header className="call-header">
        <strong>{room.name}</strong>
        <span className="muted small">{room.kind === 'video' ? 'видео' : 'аудио'} · участников: {participants.length + 1}</span>
        {connecting && <Spinner />}
        {mediaError && <span className="call-media-warning">{mediaError}</span>}
      </header>

      <div className={classNames('video-grid', allParticipants.length === 1 && 'single')}>
        {allParticipants.map((participant) => (
          <VideoTile key={participant.id} participant={participant} />
        ))}
      </div>

      <footer className="call-controls">
        <button type="button" className={classNames('call-button', !micOn && 'off')} onClick={toggleMic} title={micOn ? 'Выключить микрофон' : 'Включить микрофон'}>
          {micOn ? <Mic size={20} /> : <MicOff size={20} />}
        </button>
        {room.kind === 'video' && (
          <button type="button" className={classNames('call-button', !videoOn && 'off')} onClick={toggleVideo} title={videoOn ? 'Выключить камеру' : 'Включить камеру'}>
            {videoOn ? <Video size={20} /> : <VideoOff size={20} />}
          </button>
        )}
        <button type="button" className="call-button hangup" onClick={leave} title="Выйти">
          <PhoneOff size={20} />
        </button>
      </footer>
    </div>
  );
}

function VideoTile({ participant }: { participant: { id: number; name: string; stream: MediaStream | null; isLocal: boolean } }) {
  const videoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const element = videoRef.current;
    if (!element) return;
    if (participant.stream) {
      element.srcObject = participant.stream;
      void element.play().catch(() => undefined);
    } else {
      element.srcObject = null;
    }
  }, [participant.stream]);

  const hasVideo = participant.stream ? participant.stream.getVideoTracks().some((t) => t.enabled && t.readyState === 'live') : false;

  return (
    <div className="video-tile">
      <video ref={videoRef} autoPlay playsInline muted={participant.isLocal} />
      {!hasVideo && (
        <div className="video-placeholder">
          <Avatar id={participant.id} name={participant.name} size={56} />
        </div>
      )}
      <span className="video-label">{participant.name}</span>
    </div>
  );
}
