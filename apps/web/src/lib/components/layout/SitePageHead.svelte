<script lang="ts">
    import { SERVICE_NAME, SERVICE_URL } from '#lib/branding.ts';

    let { path, title, description }: { path: string; title: string; description: string } = $props();
    const canonical = $derived(SERVICE_URL + path);
</script>

<svelte:head>
    <title>{title}</title>
    <meta name="description" content={description} />
    <link rel="canonical" href={canonical} />
    <meta property="og:type" content="website" />
    <meta property="og:locale" content="ko_KR" />
    <meta property="og:site_name" content={SERVICE_NAME} />
    <meta property="og:title" content={title} />
    <meta property="og:description" content={description} />
    <meta property="og:url" content={canonical} />
    <meta property="og:image" content={SERVICE_URL + '/brand/logo.png'} />
    <meta property="og:image:alt" content={SERVICE_NAME + ' 로고'} />
</svelte:head>
