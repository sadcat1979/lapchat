import type { Db } from '../db/connection.js';
import type {
  AdminUserView,
  ContactDepartmentNode,
  ContactEmployeeDTO,
  ContactsTreeDTO,
  DepartmentRow,
  PublicUser,
  Role,
  UserRow,
} from '../domain.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { hashPassword } from '../lib/password.js';

export const LOGIN_PATTERN = /^[a-zA-Z0-9._-]{3,32}$/;
export const MIN_PASSWORD_LENGTH = 8;
export const MAX_PASSWORD_LENGTH = 128;

export interface CreateUserInput {
  login: string;
  password: string;
  displayName: string;
  role?: Role;
  departmentId?: number | null;
}

export interface UpdateUserInput {
  displayName?: string;
  role?: Role;
  departmentId?: number | null;
  isActive?: boolean;
  password?: string;
}

export function validateLogin(login: string): string {
  const normalized = login.trim();
  if (!LOGIN_PATTERN.test(normalized)) {
    throw badRequest('Логин должен содержать 3–32 символа: латинские буквы, цифры, точка, дефис или подчёркивание');
  }
  return normalized;
}

export function validatePassword(password: string): string {
  if (password.length < MIN_PASSWORD_LENGTH) {
    throw badRequest(`Пароль должен быть не короче ${MIN_PASSWORD_LENGTH} символов`);
  }
  if (password.length > MAX_PASSWORD_LENGTH) {
    throw badRequest(`Пароль должен быть не длиннее ${MAX_PASSWORD_LENGTH} символов`);
  }
  return password;
}

export function validateDisplayName(displayName: string): string {
  const normalized = displayName.trim();
  if (normalized.length < 1 || normalized.length > 64) {
    throw badRequest('Имя пользователя должно содержать от 1 до 64 символов');
  }
  return normalized;
}

export function toPublicUser(row: UserRow): PublicUser {
  return {
    id: row.id,
    login: row.login,
    displayName: row.display_name,
    role: row.role,
    departmentId: row.department_id,
    authSource: row.auth_source,
    isActive: row.is_active === 1,
    createdAt: row.created_at,
    lastSeenAt: row.last_seen_at,
  };
}

export class UsersService {
  constructor(private readonly db: Db) {}

  getRowById(id: number): UserRow | undefined {
    return this.db.get<UserRow>('SELECT * FROM users WHERE id = ?', id);
  }

  getRowByLogin(login: string): UserRow | undefined {
    return this.db.get<UserRow>('SELECT * FROM users WHERE login = ?', login.trim());
  }

  getPublicById(id: number): PublicUser {
    const row = this.getRowById(id);
    if (!row) throw notFound('Пользователь не найден');
    return toPublicUser(row);
  }

  getActiveById(id: number): PublicUser | null {
    const row = this.getRowById(id);
    if (!row || row.is_active !== 1) return null;
    return toPublicUser(row);
  }

  listActive(): PublicUser[] {
    return this.db
      .all<UserRow>('SELECT * FROM users WHERE is_active = 1 ORDER BY display_name COLLATE NOCASE, id')
      .map(toPublicUser);
  }

  listActiveIds(): number[] {
    return this.db.all<{ id: number }>('SELECT id FROM users WHERE is_active = 1').map((r) => r.id);
  }

  getContactsTree(): ContactsTreeDTO {
    const company = this.getCompany();
    const departments = this.db.all<DepartmentRow>(
      'SELECT * FROM departments WHERE company_id = ? ORDER BY name COLLATE NOCASE, id',
      company.id,
    );
    const users = this.db.all<UserRow>('SELECT * FROM users WHERE is_active = 1 ORDER BY display_name COLLATE NOCASE, id');

    const nodes = new Map<number, ContactDepartmentNode>();
    for (const dept of departments) {
      nodes.set(dept.id, { id: dept.id, name: dept.name, parentId: dept.parent_id, departments: [], employees: [] });
    }

    const roots: ContactDepartmentNode[] = [];
    for (const dept of departments) {
      const node = nodes.get(dept.id)!;
      const parent = dept.parent_id !== null ? nodes.get(dept.parent_id) : undefined;
      if (parent) parent.departments.push(node);
      else roots.push(node);
    }

    const rootEmployees: ContactEmployeeDTO[] = [];
    for (const user of users) {
      const employee: ContactEmployeeDTO = {
        id: user.id,
        login: user.login,
        displayName: user.display_name,
        role: user.role,
        departmentId: user.department_id,
      };
      const node = user.department_id !== null ? nodes.get(user.department_id) : undefined;
      if (node) node.employees.push(employee);
      else rootEmployees.push(employee);
    }

    return { company: { id: company.id, name: company.name }, departments: roots, employees: rootEmployees };
  }

  getCompany(): { id: number; name: string } {
    const row = this.db.get<{ id: number; name: string }>('SELECT id, name FROM companies ORDER BY id LIMIT 1');
    if (!row) throw notFound('Компания не настроена');
    return row;
  }

  updateCompanyName(name: string): { id: number; name: string } {
    const normalized = name.trim();
    if (normalized.length < 1 || normalized.length > 120) {
      throw badRequest('Название компании должно содержать от 1 до 120 символов');
    }
    const company = this.getCompany();
    this.db.run('UPDATE companies SET name = ? WHERE id = ?', normalized, company.id);
    return { id: company.id, name: normalized };
  }

  // --- Departments ---------------------------------------------------------

  listDepartments(): (DepartmentRow & { employeeCount: number })[] {
    const rows = this.db.all<DepartmentRow & { employee_count: number }>(
      `SELECT d.*, (SELECT COUNT(*) FROM users u WHERE u.department_id = d.id) AS employee_count
       FROM departments d ORDER BY d.name COLLATE NOCASE, d.id`,
    );
    return rows.map((row) => ({
      id: row.id,
      company_id: row.company_id,
      name: row.name,
      parent_id: row.parent_id,
      created_at: row.created_at,
      employeeCount: row.employee_count,
    }));
  }

  getDepartment(id: number): DepartmentRow {
    const row = this.db.get<DepartmentRow>('SELECT * FROM departments WHERE id = ?', id);
    if (!row) throw notFound('Отдел не найден');
    return row;
  }

  createDepartment(name: string, parentId?: number | null): DepartmentRow {
    const normalized = this.normalizeDepartmentName(name);
    if (parentId !== undefined && parentId !== null) this.assertDepartmentExists(parentId);
    const company = this.getCompany();
    const now = new Date().toISOString();
    const result = this.db.run(
      'INSERT INTO departments (company_id, name, parent_id, created_at) VALUES (?, ?, ?, ?)',
      company.id,
      normalized,
      parentId ?? null,
      now,
    );
    return this.getDepartment(result.lastInsertRowid);
  }

  updateDepartment(id: number, patch: { name?: string; parentId?: number | null }): DepartmentRow {
    const current = this.getDepartment(id);
    const name = patch.name !== undefined ? this.normalizeDepartmentName(patch.name) : current.name;
    let parentId = current.parent_id;
    if (patch.parentId !== undefined) {
      parentId = patch.parentId;
      if (parentId !== null) {
        if (parentId === id) throw badRequest('Отдел не может быть родителем самого себя');
        this.assertDepartmentExists(parentId);
        if (this.isDescendant(parentId, id)) {
          throw badRequest('Нельзя переместить отдел в собственный подчинённый отдел');
        }
      }
    }
    this.db.run('UPDATE departments SET name = ?, parent_id = ? WHERE id = ?', name, parentId ?? null, id);
    return this.getDepartment(id);
  }

  deleteDepartment(id: number): void {
    this.getDepartment(id);
    this.db.run('DELETE FROM departments WHERE id = ?', id);
  }

  private normalizeDepartmentName(name: string): string {
    const normalized = name.trim();
    if (normalized.length < 1 || normalized.length > 80) {
      throw badRequest('Название отдела должно содержать от 1 до 80 символов');
    }
    return normalized;
  }

  private assertDepartmentExists(id: number): void {
    const row = this.db.get<{ id: number }>('SELECT id FROM departments WHERE id = ?', id);
    if (!row) throw badRequest('Указанный отдел не существует');
  }

  private isDescendant(candidateId: number, ancestorId: number): boolean {
    let current: number | null = candidateId;
    const guard = new Set<number>();
    while (current !== null) {
      if (current === ancestorId) return true;
      if (guard.has(current)) return false;
      guard.add(current);
      const row: { parent_id: number | null } | undefined = this.db.get<{ parent_id: number | null }>(
        'SELECT parent_id FROM departments WHERE id = ?',
        current,
      );
      current = row ? row.parent_id : null;
    }
    return false;
  }

  // --- Admin user management ----------------------------------------------

  adminList(query?: string): AdminUserView[] {
    const rows = this.db.all<UserRow & { department_name: string | null }>(
      `SELECT u.*, d.name AS department_name
       FROM users u LEFT JOIN departments d ON d.id = u.department_id
       ORDER BY u.id`,
    );
    const needle = query?.trim().toLowerCase();
    const filtered = needle
      ? rows.filter(
          (r) => r.login.toLowerCase().includes(needle) || r.display_name.toLowerCase().includes(needle),
        )
      : rows;
    return filtered.map((row) => ({ ...toPublicUser(row), departmentName: row.department_name }));
  }

  adminCreate(input: CreateUserInput): AdminUserView {
    const login = validateLogin(input.login);
    const displayName = validateDisplayName(input.displayName);
    const password = validatePassword(input.password);
    const role: Role = input.role ?? 'user';
    const departmentId = input.departmentId ?? null;

    if (this.getRowByLogin(login)) throw conflict('Пользователь с таким логином уже существует');
    if (departmentId !== null) this.assertDepartmentExists(departmentId);

    const now = new Date().toISOString();
    const result = this.db.run(
      `INSERT INTO users (login, display_name, password_hash, role, department_id, auth_source, is_active, created_at)
       VALUES (?, ?, ?, ?, ?, 'local', 1, ?)`,
      login,
      displayName,
      hashPassword(password),
      role,
      departmentId,
      now,
    );
    return this.getAdminView(result.lastInsertRowid);
  }

  adminUpdate(id: number, patch: UpdateUserInput, actorId: number): AdminUserView {
    const row = this.getRowById(id);
    if (!row) throw notFound('Пользователь не найден');

    if (id === actorId && patch.isActive === false) {
      throw badRequest('Нельзя деактивировать собственную учётную запись');
    }
    if (id === actorId && patch.role === 'user' && row.role === 'admin') {
      throw badRequest('Нельзя снять роль администратора с самого себя');
    }

    const nextRole: Role = patch.role ?? row.role;
    const nextActive = patch.isActive === undefined ? row.is_active === 1 : patch.isActive;

    if (row.role === 'admin' && row.is_active === 1 && !(nextRole === 'admin' && nextActive)) {
      const others = this.db.get<{ count: number }>(
        "SELECT COUNT(*) AS count FROM users WHERE role = 'admin' AND is_active = 1 AND id != ?",
        id,
      );
      if ((others?.count ?? 0) === 0) {
        throw badRequest('В системе должен остаться хотя бы один активный администратор');
      }
    }

    const displayName = patch.displayName !== undefined ? validateDisplayName(patch.displayName) : row.display_name;
    let departmentId = row.department_id;
    if (patch.departmentId !== undefined) {
      departmentId = patch.departmentId;
      if (departmentId !== null) this.assertDepartmentExists(departmentId);
    }

    let passwordHash = row.password_hash;
    if (patch.password !== undefined) {
      passwordHash = hashPassword(validatePassword(patch.password));
    }

    this.db.run(
      'UPDATE users SET display_name = ?, role = ?, department_id = ?, is_active = ?, password_hash = ? WHERE id = ?',
      displayName,
      nextRole,
      departmentId,
      nextActive ? 1 : 0,
      passwordHash,
      id,
    );
    return this.getAdminView(id);
  }

  getAdminView(id: number): AdminUserView {
    const row = this.db.get<UserRow & { department_name: string | null }>(
      `SELECT u.*, d.name AS department_name
       FROM users u LEFT JOIN departments d ON d.id = u.department_id
       WHERE u.id = ?`,
      id,
    );
    if (!row) throw notFound('Пользователь не найден');
    return { ...toPublicUser(row), departmentName: row.department_name };
  }
}
