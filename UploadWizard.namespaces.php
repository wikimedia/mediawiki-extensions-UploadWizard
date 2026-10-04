<?php

declare( strict_types=1 );

/**
 * Namespace name definitions
 *
 * @file
 * @ingroup Extensions
 */

$namespaceNames = [];

// For wikis where the extension is not installed
if ( !defined( 'NS_CAMPAIGN' ) ) {
	define( 'NS_CAMPAIGN', 460 );
	define( 'NS_CAMPAIGN_TALK', 461 );
}

$namespaceNames['en'] = [
	NS_CAMPAIGN => 'Campaign',
	NS_CAMPAIGN_TALK => 'Campaign_talk',
];

$namespaceNames['de'] = [
	NS_CAMPAIGN => 'Kampagne',
	NS_CAMPAIGN_TALK => 'Kampagne_Diskussion',
];

$namespaceNames['zh'] = [
	NS_CAMPAIGN => 'Campaign',
	NS_CAMPAIGN_TALK => 'Campaign_talk',
];

$namespaceNames['zh-hans'] = [
	NS_CAMPAIGN => '上传活动',
	NS_CAMPAIGN_TALK => '上传活动讨论',
];

$namespaceNames['zh-hant'] = [
	NS_CAMPAIGN => '上傳活動',
	NS_CAMPAIGN_TALK => '上傳活動討論',
];

$namespaceNames['zh-hk'] = [
	NS_CAMPAIGN => '上載活動',
	NS_CAMPAIGN_TALK => '上載活動討論',
];
