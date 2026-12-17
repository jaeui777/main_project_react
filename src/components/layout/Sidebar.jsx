import { useEffect, useMemo, useRef, useState } from 'react'
import { NavLink, useLocation, useNavigate } from 'react-router-dom'
import { logoutAdmin } from '../../api/adminApi.js'
import { errorMessage } from '../../api/client.js'
import useCurrentAdmin from '../../hooks/useCurrentAdmin.js'
import useOccupancyFloors from '../../hooks/useOccupancyFloors.js'
import { buildSidebarNavigation, isSidebarItemActive } from '../../utils/sidebarNavigation.js'
import Icon from '../common/Icon.jsx'
import LiveClock from '../common/LiveClock.jsx'
import NotificationBell from '../notification/NotificationBell.jsx'

function AccountMenu() {
  const navigate = useNavigate()
  const { admin, branch, error } = useCurrentAdmin()
  const wrapper = useRef(null)
  const toggle = useRef(null)
  const [open, setOpen] = useState(false)
  const [logoutError, setLogoutError] = useState('')
  const [loggingOut, setLoggingOut] = useState(false)

  useEffect(() => {
    if (!open) return
    const closeOutside = (event) => {
      if (!wrapper.current?.contains(event.target)) setOpen(false)
    }
    document.addEventListener('pointerdown', closeOutside)
    return () => document.removeEventListener('pointerdown', closeOutside)
  }, [open])

  function handleEscape(event) {
    if (!open || event.key !== 'Escape') return
    event.preventDefault()
    setOpen(false)
    toggle.current?.focus()
  }

  async function handleLogout() {
    setLogoutError('')
    setLoggingOut(true)
    try {
      await logoutAdmin()
      navigate('/login', { replace: true })
    } catch (err) {
      setLogoutError(errorMessage(err))
      setLoggingOut(false)
    }
  }

  return (
    <div className="sidebar__account" ref={wrapper} onKeyDown={handleEscape}>
      <button type="button" className="sidebar__account-toggle" ref={toggle}
        aria-label="내 계정" title="내 계정" aria-expanded={open} aria-controls="sidebar-account"
        onClick={() => setOpen((previous) => !previous)}>
        <Icon name="user" size={17} />
        <span className="sidebar__label">내 계정</span>
        <Icon name="chevronDown" size={14} className="sidebar__chevron" />
      </button>
      <div className="sidebar__account-panel" id="sidebar-account" hidden={!open}>
        <div className="sidebar__profile">
          <strong>{admin?.name ?? '관리자'}</strong>
          {admin?.loginId && <p>{admin.loginId}</p>}
          <p>{branch?.name ?? (error ? '지점 정보를 불러오지 못했습니다.' : '지점 확인 중…')}</p>
        </div>
        {logoutError && <p className="sidebar__error" role="alert">{logoutError}</p>}
        <button type="button" className="sidebar__logout" disabled={loggingOut} onClick={handleLogout}>
          {loggingOut ? '로그아웃 중…' : '로그아웃'}
        </button>
      </div>
    </div>
  )
}

function SidebarSubnav({ id, items, pathname, expandedGroups, onToggleGroup, onNavigate, nested = false, hidden }) {
  return (
    <ul id={id} className={`sidebar__subnav${nested ? ' sidebar__subnav--nested' : ''}`} hidden={hidden}>
      {items.map((child) => {
        const childId = `${id}-${child.to.slice(1).replaceAll('/', '-')}`
        const hasChildren = Boolean(child.children?.length)
        const childActive = isSidebarItemActive(child, pathname)
        const childExpanded = expandedGroups[childId] ?? childActive

        if (!hasChildren) {
          return (
            <li key={child.to}>
              <NavLink to={child.to} end={Boolean(child.end)} className="sidebar__sublink" onClick={onNavigate}>
                {child.label}
              </NavLink>
            </li>
          )
        }

        return (
          <li key={child.to} className={`sidebar__subitem${childActive ? ' is-current' : ''}`}>
            <div className="sidebar__subitem-row">
              <NavLink to={child.to} end={Boolean(child.end)} className="sidebar__sublink" onClick={onNavigate}>
                {child.label}
              </NavLink>
              <button type="button" className="sidebar__disclosure" aria-label={`${child.label} 하위 메뉴`}
                aria-expanded={childExpanded} aria-controls={childId}
                onClick={() => onToggleGroup(childId, childExpanded)}>
                <Icon name="chevronDown" size={13} className="sidebar__chevron" />
              </button>
            </div>
            <SidebarSubnav
              id={childId}
              items={child.children}
              pathname={pathname}
              expandedGroups={expandedGroups}
              onToggleGroup={onToggleGroup}
              onNavigate={onNavigate}
              nested
              hidden={!childExpanded}
            />
          </li>
        )
      })}
    </ul>
  )
}

function Sidebar() {
  const { pathname } = useLocation()
  const { floors } = useOccupancyFloors()
  const navigation = useMemo(() => buildSidebarNavigation(floors), [floors])
  const mobileTrigger = useRef(null)
  const mobileClose = useRef(null)
  const [collapsed, setCollapsed] = useState(false)
  const [mobileOpen, setMobileOpen] = useState(false)
  const [expandedGroups, setExpandedGroups] = useState({})

  function toggleGroup(groupId, currentExpanded) {
    setExpandedGroups((groups) => ({ ...groups, [groupId]: !currentExpanded }))
  }

  function closeMobile() {
    if (!mobileOpen) return
    setMobileOpen(false)
    mobileTrigger.current?.focus()
  }

  useEffect(() => {
    if (mobileOpen) mobileClose.current?.focus()
  }, [mobileOpen])

  function handleMobileEscape(event) {
    if (mobileOpen && event.key === 'Escape' && !event.defaultPrevented) {
      event.preventDefault()
      closeMobile()
    }
  }

  return (
    <>
      <button type="button" className="sidebar-trigger" ref={mobileTrigger} aria-label="메뉴 열기"
        aria-expanded={mobileOpen} aria-controls="admin-sidebar" onClick={() => setMobileOpen(true)}>
        <Icon name="menu" size={19} /> 메뉴
      </button>
      {mobileOpen && <div className="sidebar-scrim" aria-hidden="true" onClick={closeMobile} />}
      <aside id="admin-sidebar" className={`sidebar${collapsed ? ' is-collapsed' : ''}${mobileOpen ? ' is-open' : ''}`}
        aria-label="관리자 메뉴" onKeyDown={handleMobileEscape}>
        <div className="sidebar__top">
          <NavLink to="/dashboard" className="sidebar__brand" aria-label="CHAGOK 대시보드" onClick={closeMobile}>
            <span className="sidebar__brand-mark"><Icon name="car" size={18} /></span>
            <span className="sidebar__label">CHAGOK</span>
          </NavLink>
          <button type="button" className="sidebar__collapse" aria-controls="sidebar-navigation"
            aria-expanded={!collapsed} aria-label={collapsed ? '사이드바 펼치기' : '사이드바 접기'}
            title={collapsed ? '사이드바 펼치기' : '사이드바 접기'} onClick={() => setCollapsed((previous) => !previous)}>
            <Icon name="chevronRight" size={16} />
          </button>
          <button type="button" className="sidebar__mobile-close" ref={mobileClose}
            aria-label="메뉴 닫기" onClick={closeMobile}>
            <Icon name="close" size={19} />
          </button>
        </div>

        <nav className="sidebar__nav" id="sidebar-navigation" aria-label="주 메뉴">
          <ul className="sidebar__items">
            {navigation.map((item) => {
              const id = `sidebar-${item.to.slice(1)}`
              const active = isSidebarItemActive(item, pathname)
              const childActive = Boolean(item.children?.some((child) => isSidebarItemActive(child, pathname)))
              const expanded = expandedGroups[id] ?? childActive
              return (
                <li key={item.to} className={`sidebar__item${active ? ' is-current' : ''}`}>
                  <div className="sidebar__item-row">
                    <NavLink to={item.to} className="sidebar__link" aria-label={item.label} title={item.label} onClick={closeMobile}>
                      <Icon name={item.icon} size={18} />
                      <span className="sidebar__label">{item.label}</span>
                    </NavLink>
                    {item.children && (
                      <button type="button" className="sidebar__disclosure" aria-label={`${item.label} 하위 메뉴`}
                        aria-expanded={expanded} aria-controls={id}
                        onClick={() => toggleGroup(id, expanded)}>
                        <Icon name="chevronDown" size={14} className="sidebar__chevron" />
                      </button>
                    )}
                  </div>
                  {item.children && (
                    <SidebarSubnav
                      id={id}
                      items={item.children}
                      pathname={pathname}
                      expandedGroups={expandedGroups}
                      onToggleGroup={toggleGroup}
                      onNavigate={closeMobile}
                      hidden={!expanded}
                    />
                  )}
                </li>
              )
            })}
          </ul>
        </nav>

        <div className="sidebar__footer">
          <div className="sidebar__status">
            <NotificationBell />
            <LiveClock />
          </div>
          <AccountMenu />
        </div>
      </aside>
    </>
  )
}

export default Sidebar
