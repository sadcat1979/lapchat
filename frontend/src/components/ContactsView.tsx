import { useEffect, useState, type ReactElement } from 'react';
import { Building2, ChevronDown, ChevronRight, Search } from 'lucide-react';
import { api, errorMessage } from '../api';
import type { ContactDepartment, ContactEmployee, ContactsTree } from '../types';
import { Avatar, EmptyState, Spinner } from './common';

export function ContactsView() {
  const [tree, setTree] = useState<ContactsTree | null>(null);
  const [search, setSearch] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<ContactsTree>('/api/contacts/tree')
      .then(setTree)
      .catch((e) => setError(errorMessage(e)));
  }, []);

  const needle = search.trim().toLowerCase();

  function filterEmployees(list: ContactEmployee[]): ContactEmployee[] {
    if (!needle) return list;
    return list.filter((e) => e.displayName.toLowerCase().includes(needle) || e.login.toLowerCase().includes(needle));
  }

  function departmentMatches(node: ContactDepartment): boolean {
    if (!needle) return true;
    if (node.name.toLowerCase().includes(needle)) return true;
    if (node.employees.some((e) => filterEmployees([e]).length > 0)) return true;
    return node.departments.some(departmentMatches);
  }

  function renderDepartment(node: ContactDepartment, depth = 0): ReactElement | null {
    if (!departmentMatches(node)) return null;
    const employees = filterEmployees(node.employees);
    return <DepartmentNode key={node.id} node={node} depth={depth} employees={employees} needle={needle} />;
  }

  if (error) return <div className="view-container"><p className="form-error">{error}</p></div>;
  if (!tree) return <div className="view-container"><Spinner label="Загрузка структуры компании…" /></div>;

  const rootEmployees = filterEmployees(tree.employees);

  return (
    <div className="view-container">
      <header className="view-header">
        <h2>
          <Building2 size={20} /> {tree.company.name}
        </h2>
        <div className="search-box">
          <Search size={15} />
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Поиск сотрудников и отделов" />
        </div>
      </header>

      {tree.departments.length === 0 && rootEmployees.length === 0 ? (
        <EmptyState title="Структура компании пуста" hint="Отделы и сотрудники добавляются администратором" />
      ) : (
        <div className="contacts-tree">
          {tree.departments.map((node) => renderDepartment(node))}
          {rootEmployees.length > 0 && (
            <section className="contact-group">
              <h3 className="contact-group-title">Без отдела</h3>
              <EmployeeRows employees={rootEmployees} />
            </section>
          )}
        </div>
      )}
    </div>
  );
}

function DepartmentNode({
  node,
  depth,
  employees,
  needle,
}: {
  node: ContactDepartment;
  depth: number;
  employees: ContactEmployee[];
  needle: string;
}) {
  const [open, setOpen] = useState(depth < 2 || Boolean(needle));
  const hasChildren = node.departments.length > 0 || employees.length > 0;

  return (
    <section className="contact-group" style={{ marginLeft: depth * 16 }}>
      <button type="button" className="contact-group-title department-toggle" onClick={() => setOpen((v) => !v)}>
        {hasChildren ? open ? <ChevronDown size={16} /> : <ChevronRight size={16} /> : <span className="toggle-spacer" />}
        <Building2 size={15} />
        {node.name}
        <span className="muted small">
          {node.employees.length > 0 && ` · ${node.employees.length}`}
        </span>
      </button>
      {open && (
        <>
          <EmployeeRows employees={employees} />
          {node.departments.map((child) => (
            <DepartmentNode key={child.id} node={child} depth={depth + 1} employees={filterEmployeesList(child, needle)} needle={needle} />
          ))}
        </>
      )}
    </section>
  );
}

function filterEmployeesList(node: ContactDepartment, needle: string): ContactEmployee[] {
  if (!needle) return node.employees;
  return node.employees.filter((e) => e.displayName.toLowerCase().includes(needle) || e.login.toLowerCase().includes(needle));
}

function EmployeeRows({ employees }: { employees: ContactEmployee[] }) {
  if (employees.length === 0) return null;
  return (
    <ul className="employee-list">
      {employees.map((employee) => (
        <li key={employee.id} className="employee-item">
          <Avatar id={employee.id} name={employee.displayName} size={36} />
          <span className="picker-text">
            <strong>{employee.displayName}</strong>
            <span className="muted small">{employee.login}{employee.role === 'admin' ? ' · администратор' : ''}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}
