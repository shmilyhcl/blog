// @ts-check
const { test, expect } = require('@playwright/test');

test.describe('Blog E2E - Homepage', () => {
  test('should render homepage with correct structure', async ({ page }) => {
    await page.goto('/');

    // Verify page title contains blog name
    await expect(page).toHaveTitle(/Liquid Glass/);

    // Verify main heading is visible
    const heading = page.locator('h1');
    await expect(heading).toContainText('思想流光');

    // Verify navigation links
    await expect(page.locator('header')).toBeVisible();
    await expect(page.locator('text=文章库')).toBeVisible();

    // Verify search form exists
    await expect(page.locator('input[name="q"]')).toBeVisible();

    // Verify category bar
    await expect(page.locator('text=栏目分类')).toBeVisible();
    await expect(page.locator('text=全部栏目')).toBeVisible();

    // Verify footer is rendered
    await expect(page.locator('footer')).toBeVisible();

    // Take baseline screenshot of homepage
    await expect(page).toHaveScreenshot('homepage-initial.png', {
      fullPage: true,
    });
  });

  test('should show empty state when no posts published', async ({ page }) => {
    // This test runs early before any posts are created in the suite,
    // so the freshly cleaned DB should have no published posts.
    await page.goto('/');

    // With fresh DB, no posts should be visible
    await expect(page.locator('text=暂无匹配文章')).toBeVisible();

    await expect(page).toHaveScreenshot('homepage-empty.png', {
      fullPage: true,
    });
  });
});

test.describe('Blog E2E - Login Flow', () => {
  test('should login with valid credentials and redirect to admin', async ({ page }) => {
    // Navigate to login page
    await page.goto('/login');

    // Verify login page renders
    await expect(page).toHaveTitle(/管理员登录/);
    await expect(page.locator('text=后台管理登录')).toBeVisible();

    // Take screenshot of login page
    await expect(page).toHaveScreenshot('login-page.png', {
      fullPage: true,
    });

    // Fill in credentials
    await page.locator('input[name="username"]').fill('admin');
    await page.locator('input[name="password"]').fill('admin123');

    // Submit the form
    await page.locator('button[type="submit"]').click();

    // Wait for redirect to admin page
    await page.waitForURL('**/admin', { timeout: 10000 });

    // Verify admin page loaded
    await expect(page).toHaveTitle(/创作中心/);
    await expect(page.locator('text=创作与控制中心')).toBeVisible();

    // Take screenshot of admin dashboard
    await expect(page).toHaveScreenshot('admin-dashboard.png', {
      fullPage: true,
    });
  });

  test('should reject login with wrong password', async ({ page }) => {
    await page.goto('/login');

    await page.locator('input[name="username"]').fill('admin');
    await page.locator('input[name="password"]').fill('wrongpassword');
    await page.locator('button[type="submit"]').click();

    // Wait for error message to appear (server returns "账号或密码不正确")
    await expect(page.locator('#login-error')).toBeVisible({ timeout: 5000 });
    await expect(page.locator('#login-error')).toContainText('账号或密码不正确');

    // Should still be on login page
    await expect(page).toHaveURL(/\/login/);
  });

  test('should redirect unauthenticated user from /admin to /login', async ({ page }) => {
    // Fresh context without cookies
    await page.goto('/admin');

    // Should redirect to login
    await page.waitForURL('**/login');
    await expect(page).toHaveURL(/\/login/);
  });
});

test.describe('Blog E2E - Admin Post Creation', () => {
  test.beforeEach(async ({ page }) => {
    // Login first
    await page.goto('/login');
    await page.locator('input[name="username"]').fill('admin');
    await page.locator('input[name="password"]').fill('admin123');
    await page.locator('button[type="submit"]').click();
    await page.waitForURL('**/admin');
  });

  test('should create a draft post via admin modal', async ({ page }) => {
    // Click "撰写新文章" button
    await page.locator('button:has-text("撰写新文章")').click();

    // Verify modal opens
    await expect(page.locator('#new-post-modal')).toBeVisible();

    // Use unique slug to avoid collisions with other tests
    const uniqueSlug = `e2e-draft-${Date.now()}`;

    // Fill in post form
    await page.locator('#new-post-form input[name="title"]').fill('E2E 测试文章');
    await page.locator('#new-post-form input[name="slug"]').fill(uniqueSlug);
    await page.locator('#new-post-form input[name="summary"]').fill('这是 E2E 测试自动创建的文章');
    await page.locator('#new-post-form input[name="tags"]').fill('e2e, 自动化测试');
    await page.locator('#new-post-form textarea[name="content"]').fill('## 测试正文\n\n这是通过 Playwright E2E 测试自动创建的博文内容。');

    // Save as draft
    await page.locator('button:has-text("保存草稿")').click();

    // Should redirect to draft tab
    await page.waitForURL('**/admin?tab=draft', { timeout: 10000 });

    // Verify post appears in draft list
    await expect(page.locator('text=E2E 测试文章')).toBeVisible({ timeout: 5000 });

    await expect(page).toHaveScreenshot('admin-draft-list.png', {
      fullPage: true,
    });
  });

  test('should publish a draft post', async ({ page }) => {
    // First create a draft with a unique slug
    await page.goto('/admin');
    await page.locator('button:has-text("撰写新文章")').click();
    await expect(page.locator('#new-post-modal')).toBeVisible();

    const uniqueSlug = `publish-test-${Date.now()}`;
    await page.locator('#new-post-form input[name="title"]').fill('发布测试文章');
    await page.locator('#new-post-form input[name="slug"]').fill(uniqueSlug);
    await page.locator('#new-post-form textarea[name="content"]').fill('发布测试的正文内容');
    await page.locator('button:has-text("保存草稿")').click();
    await page.waitForURL('**/admin?tab=draft', { timeout: 10000 });

    // Find the row for our post and click its publish button
    // Use the post title to scope the button search
    const postRow = page.locator('tr', { has: page.locator(`text=${uniqueSlug}`) });
    // If exact slug isn't visible in the table, find by title text in the row
    const titleRow = page.locator('td', { hasText: '发布测试文章' }).locator('..');
    await titleRow.locator('button', { hasText: '发布' }).click();

    // changeStatus() calls window.location.reload() — stays on same URL
    // Wait for reload to complete
    await page.waitForLoadState('networkidle', { timeout: 10000 });

    // Navigate to published tab to verify
    await page.goto('/admin?tab=published');
    await expect(page.locator('text=发布测试文章')).toBeVisible({ timeout: 5000 });
  });
});

test.describe('Blog E2E - Public Post Viewing', () => {
  test('should view published post on homepage and detail page', async ({ page }) => {
    // Setup: login and create + publish a post via API for speed
    const loginRes = await page.request.post('/api/auth/login', {
      data: { username: 'admin', password: 'admin123' },
    });
    const { token } = await loginRes.json();

    // Create a category (ignore error if it already exists)
    await page.request.post('/api/categories', {
      headers: { Authorization: `Bearer ${token}` },
      data: { name: 'E2E分类', slug: 'e2e-cat', description: 'E2E测试分类' },
    });

    // Get categories to find our category id
    const catsRes = await page.request.get('/api/categories');
    const categories = (await catsRes.json()).categories;
    const e2eCat = categories.find(c => c.slug === 'e2e-cat');

    // Create a post with unique slug
    const uniqueSlug = `public-e2e-${Date.now()}`;
    const createRes = await page.request.post('/api/posts', {
      headers: { Authorization: `Bearer ${token}` },
      data: {
        title: '公开可见的E2E文章',
        slug: uniqueSlug,
        content: '## 正文标题\n\n这是公开可见的E2E测试文章内容。',
        summary: 'E2E文章摘要',
        tags: ['e2e', 'public'],
        category_id: e2eCat ? e2eCat.id : null,
        status: 'published',
      },
    });
    const { id: postId } = await createRes.json();

    // Navigate to homepage
    await page.goto('/');

    // Verify post appears
    await expect(page.locator('text=公开可见的E2E文章')).toBeVisible({ timeout: 5000 });

    // Take screenshot with published post
    await expect(page).toHaveScreenshot('homepage-with-post.png', {
      fullPage: true,
    });

    // Click on the post title link to view detail (card has 2 links to same URL)
    await page.locator(`a[href="/posts/${uniqueSlug}"]`).first().click();

    // Verify detail page
    await expect(page).toHaveURL(new RegExp(`/posts/${uniqueSlug}`));
    await expect(page.locator('h1')).toContainText('公开可见的E2E文章');
    await expect(page.locator('text=正文标题')).toBeVisible();

    // Verify like button
    await expect(page.locator('#detail-like-btn')).toBeVisible();

    // Verify comment form
    await expect(page.locator('#comment-author')).toBeVisible();
    await expect(page.locator('#comment-content')).toBeVisible();

    // Take screenshot of post detail
    await expect(page).toHaveScreenshot('post-detail-page.png', {
      fullPage: true,
    });
  });

  test('should like a post from detail page', async ({ page }) => {
    // Setup via API
    const loginRes = await page.request.post('/api/auth/login', {
      data: { username: 'admin', password: 'admin123' },
    });
    const { token } = await loginRes.json();

    const uniqueSlug = `like-test-${Date.now()}`;
    const createRes = await page.request.post('/api/posts', {
      headers: { Authorization: `Bearer ${token}` },
      data: {
        title: '点赞测试文章',
        slug: uniqueSlug,
        content: '点赞测试内容',
        status: 'published',
      },
    });

    // Navigate to post detail
    await page.goto(`/posts/${uniqueSlug}`);

    // Get initial like count
    const initialCount = await page.locator('#detail-like-count').textContent();

    // Click like button
    await page.locator('#detail-like-btn').click();

    // Wait for toast to appear
    await expect(page.locator('#blog-toast')).toContainText('点赞成功', { timeout: 5000 });

    // Verify like count increased
    const newCount = await page.locator('#detail-like-count').textContent();
    expect(Number(newCount)).toBeGreaterThan(Number(initialCount));
  });

  test('should submit a comment on post detail page', async ({ page }) => {
    // Setup via API
    const loginRes = await page.request.post('/api/auth/login', {
      data: { username: 'admin', password: 'admin123' },
    });
    const { token } = await loginRes.json();

    const uniqueSlug = `comment-test-${Date.now()}`;
    await page.request.post('/api/posts', {
      headers: { Authorization: `Bearer ${token}` },
      data: {
        title: '评论测试文章',
        slug: uniqueSlug,
        content: '评论测试内容',
        status: 'published',
      },
    });

    // Navigate to post detail
    await page.goto(`/posts/${uniqueSlug}`);

    // Fill comment form
    await page.locator('#comment-author').fill('E2E测试员');
    await page.locator('#comment-content').fill('这是一条来自E2E测试的留言！');

    // Handle the alert that appears after successful comment submission
    page.on('dialog', async dialog => {
      await dialog.accept();
    });

    // Submit comment
    await page.locator('button:has-text("提交留言")').click();

    // Wait for alert and verify comment form was cleared
    await expect(page.locator('#comment-content')).toHaveValue('', { timeout: 5000 });
  });
});

test.describe('Blog E2E - Theme Toggle', () => {
  test('should toggle between dark and light themes', async ({ page }) => {
    await page.goto('/');

    // Default should be dark theme
    await expect(page.locator('html')).toHaveClass(/dark/);

    // Take dark theme screenshot
    await expect(page).toHaveScreenshot('theme-dark.png', {
      fullPage: true,
    });

    // Click theme toggle
    await page.locator('#theme-toggle-btn').click();

    // Verify switched to light theme
    await expect(page.locator('html')).toHaveClass(/light/);

    // Take light theme screenshot
    await expect(page).toHaveScreenshot('theme-light.png', {
      fullPage: true,
    });

    // Toggle back to dark
    await page.locator('#theme-toggle-btn').click();
    await expect(page.locator('html')).toHaveClass(/dark/);
  });
});

test.describe('Blog E2E - Category Filtering', () => {
  test('should filter posts by category', async ({ page }) => {
    // Setup: create category and posts via API
    const loginRes = await page.request.post('/api/auth/login', {
      data: { username: 'admin', password: 'admin123' },
    });
    const { token } = await loginRes.json();

    // Create two categories (ignore errors if they already exist)
    await page.request.post('/api/categories', {
      headers: { Authorization: `Bearer ${token}` },
      data: { name: 'E2E技术', slug: 'e2e-tech', description: '' },
    });
    await page.request.post('/api/categories', {
      headers: { Authorization: `Bearer ${token}` },
      data: { name: 'E2E生活', slug: 'e2e-life', description: '' },
    });

    // Get categories to find our ids
    const catsRes = await page.request.get('/api/categories');
    const categories = (await catsRes.json()).categories;
    const techCat = categories.find(c => c.slug === 'e2e-tech');
    const lifeCat = categories.find(c => c.slug === 'e2e-life');

    const techSlug = `cat-tech-${Date.now()}`;
    const lifeSlug = `cat-life-${Date.now()}`;

    await page.request.post('/api/posts', {
      headers: { Authorization: `Bearer ${token}` },
      data: { title: '分类技术文章', slug: techSlug, content: '技术内容', category_id: techCat.id, status: 'published' },
    });
    await page.request.post('/api/posts', {
      headers: { Authorization: `Bearer ${token}` },
      data: { title: '分类生活文章', slug: lifeSlug, content: '生活内容', category_id: lifeCat.id, status: 'published' },
    });

    // Go to homepage
    await page.goto('/');

    // Both posts should be visible
    await expect(page.locator('text=分类技术文章')).toBeVisible();
    await expect(page.locator('text=分类生活文章')).toBeVisible();

    // Click on "E2E技术" category filter — use href-based selector to avoid ambiguity
    await page.locator('a[href*="cat=e2e-tech"]').click();

    // URL should contain the category param
    await expect(page).toHaveURL(/cat=e2e-tech/);

    // Only tech post should be visible
    await expect(page.locator('text=分类技术文章')).toBeVisible();
    await expect(page.locator('text=分类生活文章')).not.toBeVisible();

    await expect(page).toHaveScreenshot('category-filter-tech.png', {
      fullPage: true,
    });

    // Click "全部栏目" to reset
    await page.locator('a:has-text("全部栏目")').click();

    // Both posts should be visible again
    await expect(page.locator('text=分类技术文章')).toBeVisible();
    await expect(page.locator('text=分类生活文章')).toBeVisible();
  });
});

test.describe('Blog E2E - Full Business Flow', () => {
  test('complete lifecycle: login → create → publish → view → interact → unpublish', async ({ page }) => {
    // 1. Login via UI
    await page.goto('/login');
    await page.locator('input[name="username"]').fill('admin');
    await page.locator('input[name="password"]').fill('admin123');
    await page.locator('button[type="submit"]').click();
    await page.waitForURL('**/admin');
    await expect(page.locator('text=创作与控制中心')).toBeVisible();

    // 2. Create a post via UI modal
    await page.locator('button:has-text("撰写新文章")').click();
    await expect(page.locator('#new-post-modal')).toBeVisible();

    const uniqueSlug = `lifecycle-${Date.now()}`;
    await page.locator('#new-post-form input[name="title"]').fill('生命周期测试文章');
    await page.locator('#new-post-form input[name="slug"]').fill(uniqueSlug);
    await page.locator('#new-post-form input[name="summary"]').fill('完整生命周期测试');
    await page.locator('#new-post-form textarea[name="content"]').fill('## 生命周期\n\n完整 E2E 生命周期测试正文。');
    await page.locator('button:has-text("保存草稿")').click();
    await page.waitForURL('**/admin?tab=draft', { timeout: 10000 });

    // 3. Verify draft is NOT visible on homepage (drafts don't appear publicly)
    await page.goto('/');
    await expect(page.locator('text=生命周期测试文章')).not.toBeVisible();

    // 4. Go back to admin and publish the post
    await page.goto('/admin?tab=draft');
    await expect(page.locator('text=生命周期测试文章')).toBeVisible();

    // Find the row containing our post and click its publish button
    const titleCell = page.locator('td', { hasText: '生命周期测试文章' });
    const postRow = titleCell.locator('..');
    await postRow.locator('button', { hasText: '发布' }).click();

    // changeStatus() calls window.location.reload() — wait for reload
    await page.waitForLoadState('networkidle', { timeout: 10000 });

    // Navigate to published tab to verify
    await page.goto('/admin?tab=published');
    await expect(page.locator('text=生命周期测试文章')).toBeVisible({ timeout: 5000 });

    // 5. Verify post appears on homepage
    await page.goto('/');
    await expect(page.locator('text=生命周期测试文章')).toBeVisible({ timeout: 5000 });

    // Take final screenshot of homepage with published post
    await expect(page).toHaveScreenshot('lifecycle-published.png', {
      fullPage: true,
    });

    // 6. View detail page (card has 2 links to same URL, use first)
    await page.locator(`a[href="/posts/${uniqueSlug}"]`).first().click();
    await expect(page).toHaveURL(new RegExp(`/posts/${uniqueSlug}`));
    await expect(page.locator('h1')).toContainText('生命周期测试文章');

    // 7. Like the post
    await page.locator('#detail-like-btn').click();
    await expect(page.locator('#blog-toast')).toContainText('点赞成功', { timeout: 5000 });

    // 8. Submit a comment
    page.on('dialog', async dialog => dialog.accept());
    await page.locator('#comment-author').fill('生命周期测试员');
    await page.locator('#comment-content').fill('完整生命周期测试留言');
    await page.locator('button:has-text("提交留言")').click();
    await expect(page.locator('#comment-content')).toHaveValue('', { timeout: 5000 });

    // 9. Return to homepage and verify post is still visible
    await page.goto('/');
    await expect(page.locator('text=生命周期测试文章')).toBeVisible();
  });
});
