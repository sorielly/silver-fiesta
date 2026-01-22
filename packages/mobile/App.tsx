/**
 * Fantasy NHL Dynasty App v1.6.5
 * React Native Mobile Client
 */

import React from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { NavigationContainer } from '@react-navigation/native';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { View, Text, StyleSheet } from 'react-native';
import { COLORS, TYPOGRAPHY } from './src/theme/design-system';

const queryClient = new QueryClient();
const Tab = createBottomTabNavigator();

// Placeholder screens per spec bottom_tab_router
function HomeScreen() {
  return (
    <View style={styles.screen}>
      <Text style={styles.title}>League Home</Text>
      <Text style={styles.subtitle}>LEAGUE_HOME screen</Text>
    </View>
  );
}

function LineupScreen() {
  return (
    <View style={styles.screen}>
      <Text style={styles.title}>Daily Lineup</Text>
      <Text style={styles.subtitle}>LINEUP_DAILY screen</Text>
    </View>
  );
}

function PlayersScreen() {
  return (
    <View style={styles.screen}>
      <Text style={styles.title}>Players</Text>
      <Text style={styles.subtitle}>PLAYERS_LIST screen</Text>
    </View>
  );
}

function LeagueScreen() {
  return (
    <View style={styles.screen}>
      <Text style={styles.title}>League Hub</Text>
      <Text style={styles.subtitle}>LEAGUE_HUB screen</Text>
    </View>
  );
}

function ProfileScreen() {
  return (
    <View style={styles.screen}>
      <Text style={styles.title}>Profile</Text>
      <Text style={styles.subtitle}>PROFILE_HOME screen</Text>
    </View>
  );
}

export default function App() {
  return (
    <SafeAreaProvider>
      <QueryClientProvider client={queryClient}>
        <NavigationContainer>
          <Tab.Navigator
            screenOptions={{
              tabBarStyle: {
                backgroundColor: COLORS.surface,
                borderTopColor: COLORS.border,
              },
              tabBarActiveTintColor: COLORS.accent.primary,
              tabBarInactiveTintColor: COLORS.text.secondary,
              headerStyle: {
                backgroundColor: COLORS.surface,
              },
              headerTintColor: COLORS.text.primary,
            }}
          >
            <Tab.Screen name="Home" component={HomeScreen} />
            <Tab.Screen name="Lineup" component={LineupScreen} />
            <Tab.Screen name="Players" component={PlayersScreen} />
            <Tab.Screen name="League" component={LeagueScreen} />
            <Tab.Screen name="Profile" component={ProfileScreen} />
          </Tab.Navigator>
        </NavigationContainer>
      </QueryClientProvider>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: COLORS.bg,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 16,
  },
  title: {
    ...TYPOGRAPHY.screenTitle,
    color: COLORS.text.primary,
    marginBottom: 8,
  },
  subtitle: {
    ...TYPOGRAPHY.body,
    color: COLORS.text.secondary,
  },
});
