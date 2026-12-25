export type Role = 'admin' | 'user';
export type ChatType = 'direct' | 'group';
export type MessageKind = 'text' | 'file' | 'system';
export type RoomKind = 'audio' | 'video';
export type MemberRole = 'owner' | 'member';

export interface UserRow {
  id: number;
  login: string;
  display_name: string;
  password_hash: string | null;
  role: Role;
  department_id: number | null;
  auth_source: 'local' | 'ldap';
  is_active: number;
  created_at: string;
  last_seen_at: string | null;
}

export interface PublicUser {
  id: number;
  login: string;
  displayName: string;
  role: Role;
  departmentId: number | null;
  authSource: 'local' | 'ldap';
  isActive: boolean;
  createdAt: string;
  lastSeenAt: string | null;
}

export interface AdminUserView extends PublicUser {
  departmentName: string | null;
}

export interface ChatRow {
  id: number;
  type: ChatType;
  title: string | null;
  created_by: number;
  created_at: string;
  direct_key: string | null;
}

export interface ChatMemberRow {
  chat_id: number;
  user_id: number;
  role: MemberRole;
  joined_at: string;
  last_read_message_id: number;
}

export interface MessageRow {
  id: number;
  chat_id: number;
  sender_id: number;
  kind: MessageKind;
  body: string;
  created_at: string;
}

export interface FileRow {
  id: number;
  chat_id: number;
  message_id: number | null;
  uploader_id: number;
  original_name: string;
  stored_name: string;
  mime_type: string;
  size: number;
  created_at: string;
}

export interface MessageFileDTO {
  id: number;
  name: string;
  mimeType: string;
  size: number;
  url: string;
}

export interface MessageReadDTO {
  userId: number;
  displayName: string;
  readAt: string;
}

export interface MessageDTO {
  id: number;
  chatId: number;
  senderId: number;
  senderName: string;
  senderLogin: string;
  kind: MessageKind;
  body: string;
  createdAt: string;
  file: MessageFileDTO | null;
  readBy: MessageReadDTO[];
}

export interface ChatMemberDTO {
  id: number;
  login: string;
  displayName: string;
  role: MemberRole;
}

export interface ChatSummaryDTO {
  id: number;
  type: ChatType;
  title: string;
  createdBy: number;
  createdAt: string;
  peer: ChatMemberDTO | null;
  members: ChatMemberDTO[];
  lastMessage: MessageDTO | null;
  unreadCount: number;
  lastReadMessageId: number;
  myRole: MemberRole;
}

export interface ChatDetailsDTO {
  id: number;
  type: ChatType;
  title: string;
  createdBy: number;
  createdAt: string;
  peer: ChatMemberDTO | null;
  members: ChatMemberDTO[];
  myRole: MemberRole;
}

export interface ContactEmployeeDTO {
  id: number;
  login: string;
  displayName: string;
  role: Role;
  departmentId: number | null;
}

export interface ContactDepartmentNode {
  id: number;
  name: string;
  parentId: number | null;
  departments: ContactDepartmentNode[];
  employees: ContactEmployeeDTO[];
}

export interface ContactsTreeDTO {
  company: { id: number; name: string };
  departments: ContactDepartmentNode[];
  employees: ContactEmployeeDTO[];
}

export interface DepartmentRow {
  id: number;
  company_id: number;
  name: string;
  parent_id: number | null;
  created_at: string;
}

export interface BroadcastRow {
  id: number;
  author_id: number;
  title: string;
  body: string;
  created_at: string;
}

export interface BroadcastInboxDTO {
  id: number;
  title: string;
  body: string;
  authorId: number;
  authorName: string;
  createdAt: string;
  readAt: string | null;
}

export interface BroadcastSentDTO {
  id: number;
  title: string;
  body: string;
  createdAt: string;
  totalRecipients: number;
  readCount: number;
}

export interface BroadcastRecipientDTO {
  userId: number;
  login: string;
  displayName: string;
  readAt: string | null;
}

export interface BroadcastDetailsDTO {
  id: number;
  title: string;
  body: string;
  authorId: number;
  authorName: string;
  createdAt: string;
  recipients: BroadcastRecipientDTO[];
  readCount: number;
  isAuthor: boolean;
  myReadAt: string | null;
}

export interface KanbanAssigneeDTO {
  id: number;
  login: string;
  displayName: string;
}

export interface KanbanCardDTO {
  id: number;
  columnId: number;
  title: string;
  description: string;
  assignee: KanbanAssigneeDTO | null;
  createdBy: KanbanAssigneeDTO;
  position: number;
  createdAt: string;
  updatedAt: string;
}

export interface KanbanColumnDTO {
  id: number;
  title: string;
  position: number;
  cards: KanbanCardDTO[];
}

export interface ForumTopicSummaryDTO {
  id: number;
  title: string;
  authorId: number;
  authorName: string;
  createdAt: string;
  postsCount: number;
  lastActivityAt: string;
}

export interface ForumPostDTO {
  id: number;
  topicId: number;
  authorId: number;
  authorName: string;
  authorLogin: string;
  body: string;
  createdAt: string;
}

export interface ForumTopicDetailsDTO {
  id: number;
  title: string;
  body: string;
  authorId: number;
  authorName: string;
  authorLogin: string;
  createdAt: string;
  posts: ForumPostDTO[];
}

export interface RoomDTO {
  id: number;
  name: string;
  kind: RoomKind;
  createdBy: number;
  createdByName: string;
  createdAt: string;
  isActive: boolean;
  participants: RoomParticipantDTO[];
}

export interface RoomParticipantDTO {
  userId: number;
  login: string;
  displayName: string;
  audio: boolean;
  video: boolean;
}

export interface AuditEntryDTO {
  id: number;
  userId: number | null;
  userLogin: string | null;
  action: string;
  details: string;
  ip: string | null;
  createdAt: string;
}

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
  accessTokenExpiresIn: number;
  refreshTokenExpiresIn: number;
}

export interface AuthResult extends AuthTokens {
  user: PublicUser;
}
