export type Role = 'admin' | 'user';
export type ChatType = 'direct' | 'group';
export type MessageKind = 'text' | 'file' | 'system';
export type RoomKind = 'audio' | 'video';

export interface User {
  id: number;
  login: string;
  displayName: string;
  role: Role;
  departmentId: number | null;
  authSource: 'local' | 'ldap';
  isActive: boolean;
  createdAt: string;
  lastSeenAt: string | null;
  online?: boolean;
}

export interface AdminUser extends User {
  departmentName: string | null;
}

export interface AuthResponse {
  accessToken: string;
  refreshToken: string;
  accessTokenExpiresIn: number;
  refreshTokenExpiresIn: number;
  user: User;
}

export interface MessageFile {
  id: number;
  name: string;
  mimeType: string;
  size: number;
  url: string;
}

export interface MessageRead {
  userId: number;
  displayName: string;
  readAt: string;
}

export interface Message {
  id: number;
  chatId: number;
  senderId: number;
  senderName: string;
  senderLogin: string;
  kind: MessageKind;
  body: string;
  createdAt: string;
  file: MessageFile | null;
  readBy: MessageRead[];
}

export interface ChatMember {
  id: number;
  login: string;
  displayName: string;
  role: 'owner' | 'member';
}

export interface ChatSummary {
  id: number;
  type: ChatType;
  title: string;
  createdBy: number;
  createdAt: string;
  peer: ChatMember | null;
  members: ChatMember[];
  lastMessage: Message | null;
  unreadCount: number;
  lastReadMessageId: number;
  myRole: 'owner' | 'member';
}

export interface ChatDetails {
  id: number;
  type: ChatType;
  title: string;
  createdBy: number;
  createdAt: string;
  peer: ChatMember | null;
  members: ChatMember[];
  myRole: 'owner' | 'member';
}

export interface ContactEmployee {
  id: number;
  login: string;
  displayName: string;
  role: Role;
  departmentId: number | null;
}

export interface ContactDepartment {
  id: number;
  name: string;
  parentId: number | null;
  departments: ContactDepartment[];
  employees: ContactEmployee[];
}

export interface ContactsTree {
  company: { id: number; name: string };
  departments: ContactDepartment[];
  employees: ContactEmployee[];
}

export interface Department {
  id: number;
  company_id: number;
  name: string;
  parent_id: number | null;
  created_at: string;
  employeeCount: number;
}

export interface BroadcastInboxItem {
  id: number;
  title: string;
  body: string;
  authorId: number;
  authorName: string;
  createdAt: string;
  readAt: string | null;
}

export interface BroadcastSentItem {
  id: number;
  title: string;
  body: string;
  createdAt: string;
  totalRecipients: number;
  readCount: number;
}

export interface BroadcastRecipient {
  userId: number;
  login: string;
  displayName: string;
  readAt: string | null;
}

export interface BroadcastDetails {
  id: number;
  title: string;
  body: string;
  authorId: number;
  authorName: string;
  createdAt: string;
  recipients: BroadcastRecipient[];
  readCount: number;
  isAuthor: boolean;
  myReadAt: string | null;
}

export interface KanbanUser {
  id: number;
  login: string;
  displayName: string;
}

export interface KanbanCard {
  id: number;
  columnId: number;
  title: string;
  description: string;
  assignee: KanbanUser | null;
  createdBy: KanbanUser;
  position: number;
  createdAt: string;
  updatedAt: string;
}

export interface KanbanColumn {
  id: number;
  title: string;
  position: number;
  cards: KanbanCard[];
}

export interface ForumTopicSummary {
  id: number;
  title: string;
  authorId: number;
  authorName: string;
  createdAt: string;
  postsCount: number;
  lastActivityAt: string;
}

export interface ForumPost {
  id: number;
  topicId: number;
  authorId: number;
  authorName: string;
  authorLogin: string;
  body: string;
  createdAt: string;
}

export interface ForumTopicDetails {
  id: number;
  title: string;
  body: string;
  authorId: number;
  authorName: string;
  authorLogin: string;
  createdAt: string;
  posts: ForumPost[];
}

export interface RoomParticipant {
  userId: number;
  login: string;
  displayName: string;
  audio: boolean;
  video: boolean;
}

export interface Room {
  id: number;
  name: string;
  kind: RoomKind;
  createdBy: number;
  createdByName: string;
  createdAt: string;
  isActive: boolean;
  participants: RoomParticipant[];
}

export interface IceServer {
  urls: string | string[];
  username?: string;
  credential?: string;
}

export interface AuditEntry {
  id: number;
  userId: number | null;
  userLogin: string | null;
  action: string;
  details: string;
  ip: string | null;
  createdAt: string;
}

export interface AdminStats {
  users: number;
  activeUsers: number;
  onlineUsers: number;
  departments: number;
  chats: number;
  messages: number;
  files: number;
  fileBytes: number;
  broadcasts: number;
  activeRooms: number;
  forumTopics: number;
  kanbanCards: number;
}

export interface BackupStats {
  users: number;
  departments: number;
  chats: number;
  messages: number;
  files: number;
  fileBytes: number;
  broadcasts: number;
  forumTopics: number;
  forumPosts: number;
  kanbanCards: number;
  rooms: number;
}

export interface BackupInfo {
  schemaVersion: number;
  stats: BackupStats;
  maxArchiveBytes: number;
}

export interface BackupImportResult {
  stats: BackupStats;
  schemaVersion: number;
  createdAt: string;
  filesRestored: number;
  missingFiles: string[];
  requiresRelogin: boolean;
}

export type SectionId = 'chats' | 'contacts' | 'broadcasts' | 'kanban' | 'forum' | 'rooms' | 'admin';
