import { Suspense, lazy } from 'react'
import type { ReactNode } from 'react'
import { Navigate, Route, Routes } from 'react-router-dom'
import { Spin } from 'antd'
import { useAuth } from './auth'
import AppLayout from './layouts/AppLayout'
import { can, isAdmin, isReviewer } from './utils'

const LoginPage = lazy(() => import('./pages/LoginPage'))
const DashboardPage = lazy(() => import('./pages/DashboardPage'))
const ProfilePage = lazy(() => import('./pages/ProfilePage'))
const MemoryPage = lazy(() => import('./pages/MemoryPage'))
const DocumentsPage = lazy(() => import('./pages/DocumentsPage'))
const DocumentEditPage = lazy(() => import('./pages/DocumentEditPage'))
const DocumentDetailPage = lazy(() => import('./pages/DocumentDetailPage'))
const SearchPage = lazy(() => import('./pages/SearchPage'))
const ChatPage = lazy(() => import('./pages/ChatPage'))
const GraphPage = lazy(() => import('./pages/GraphPage'))
const UsersPage = lazy(() => import('./pages/admin/UsersPage'))
const RolesPage = lazy(() => import('./pages/admin/RolesPage'))
const TeamsPage = lazy(() => import('./pages/admin/TeamsPage'))
const ReviewsPage = lazy(() => import('./pages/admin/ReviewsPage'))
const CategoriesPage = lazy(() => import('./pages/admin/CategoriesPage'))
const BroadcastPage = lazy(() => import('./pages/admin/BroadcastPage'))
const AuditLogsPage = lazy(() => import('./pages/admin/AuditLogsPage'))
const FavoritesPage = lazy(() => import('./pages/FavoritesPage'))
const DocumentVersionsPage = lazy(() => import('./pages/DocumentVersionsPage'))
const NotificationsPage = lazy(() => import('./pages/NotificationsPage'))
const SharePage = lazy(() => import('./pages/SharePage'))

function PageFallback() {
  return (
    <div className="kh-route-loading" role="status" aria-label="页面加载中">
      <Spin />
    </div>
  )
}

function Guard({ children }: { children: ReactNode }) {
  const user = useAuth()
  if (!user) return <Navigate to="/login" replace />
  return children
}

function Perm({ code, children }: { code: string; children: ReactNode }) {
  const user = useAuth()
  if (!can(user, code)) return <Navigate to="/dashboard" replace />
  return children
}

export default function App() {
  const user = useAuth()
  return (
    <Suspense fallback={<PageFallback />}>
      <Routes>
      <Route
        path="/login"
        element={user ? <Navigate to="/dashboard" replace /> : <LoginPage />}
      />
      {/* 分享链接免登录访问 */}
      <Route path="/share/:code" element={<SharePage />} />
      <Route
        path="/"
        element={
          <Guard>
            <AppLayout />
          </Guard>
        }
      >
        <Route index element={<Navigate to="/dashboard" replace />} />
        <Route path="dashboard" element={<DashboardPage />} />
        <Route
          path="documents"
          element={
            <Perm code="document:list">
              <DocumentsPage />
            </Perm>
          }
        />
        <Route
          path="favorites"
          element={
            <Perm code="document:list">
              <FavoritesPage />
            </Perm>
          }
        />
        {/* 在线新建文档已收口为列表页弹窗，旧书签链接统一回流至全部文档 */}
        <Route
          path="documents/new"
          element={<Navigate to="/documents" replace />}
        />
        <Route
          path="documents/:id/versions"
          element={
            <Perm code="document:edit">
              <DocumentVersionsPage />
            </Perm>
          }
        />
        <Route
          path="documents/:id/edit"
          element={
            <Perm code="document:edit">
              <DocumentEditPage />
            </Perm>
          }
        />
        <Route
          path="documents/:id"
          element={
            <Perm code="document:list">
              <DocumentDetailPage />
            </Perm>
          }
        />
        <Route
          path="search"
          element={
            <Perm code="search">
              <SearchPage />
            </Perm>
          }
        />
        <Route
          path="chat"
          element={
            <Perm code="search">
              <ChatPage />
            </Perm>
          }
        />
        <Route
          path="graph"
          element={
            <Perm code="search">
              <GraphPage />
            </Perm>
          }
        />
        <Route path="notifications" element={<NotificationsPage />} />
        <Route
          path="profile"
          element={
            <Perm code="profile">
              <ProfilePage />
            </Perm>
          }
        />
        <Route
          path="profile/memory"
          element={
            <Perm code="profile">
              <MemoryPage />
            </Perm>
          }
        />
        <Route
          path="admin/users"
          element={
            isAdmin(user) || can(user, 'system:user') ? (
              <UsersPage />
            ) : (
              <Navigate to="/dashboard" replace />
            )
          }
        />
        <Route
          path="admin/roles"
          element={
            isAdmin(user) || can(user, 'system:role') ? (
              <RolesPage />
            ) : (
              <Navigate to="/dashboard" replace />
            )
          }
        />
        <Route
          path="admin/teams"
          element={
            isAdmin(user) || can(user, 'system:team') ? (
              <TeamsPage />
            ) : (
              <Navigate to="/dashboard" replace />
            )
          }
        />
        <Route
          path="admin/categories"
          element={
            isAdmin(user) || can(user, 'document:category') ? (
              <CategoriesPage />
            ) : (
              <Navigate to="/dashboard" replace />
            )
          }
        />
        <Route
          path="admin/notifications"
          element={
            isAdmin(user) ? (
              <BroadcastPage />
            ) : (
              <Navigate to="/dashboard" replace />
            )
          }
        />
        <Route
          path="admin/audit-logs"
          element={
            isAdmin(user) ? (
              <AuditLogsPage />
            ) : (
              <Navigate to="/dashboard" replace />
            )
          }
        />
        <Route
          path="admin/reviews"
          element={
            isReviewer(user) ? (
              <ReviewsPage />
            ) : (
              <Navigate to="/dashboard" replace />
            )
          }
        />
      </Route>
      <Route
        path="*"
        element={<Navigate to={user ? '/dashboard' : '/login'} replace />}
      />
      </Routes>
    </Suspense>
  )
}
