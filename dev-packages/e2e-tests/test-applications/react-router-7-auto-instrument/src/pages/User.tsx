import * as React from 'react';
import { Link } from 'react-router';

const User = () => {
  return (
    <>
      <p id="user">User</p>
      <Link to="/users/6" id="navigation-next">
        next user
      </Link>
      <Link to="/" id="home">
        home
      </Link>
    </>
  );
};

export default User;
